package common

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"mime/multipart"
	"net"
	"net/smtp"
	"net/textproto"
	"strings"
	"time"
)

var smtpOperationTimeout = 10 * time.Second

type smtpSafeError struct {
	cause error
}

func (e *smtpSafeError) Error() string {
	if errors.Is(e.cause, context.DeadlineExceeded) {
		return "timeout"
	}
	var netErr net.Error
	if errors.As(e.cause, &netErr) && netErr.Timeout() {
		return "timeout"
	}
	return "failed"
}

func (e *smtpSafeError) Unwrap() error {
	return e.cause
}

func wrapSMTPStageError(stage string, err error) error {
	return fmt.Errorf("SMTP %s %w", stage, &smtpSafeError{cause: err})
}

// Keep the transport settings fixed throughout each delivery.
type smtpSettings struct {
	server             string
	port               int
	from               string
	username           string
	password           string
	implicitTLS        bool
	startTLS           bool
	insecureSkipVerify bool
	forceLogin         bool
}

func smtpSettingsSnapshot() smtpSettings {
	OptionMapRWMutex.RLock()
	defer OptionMapRWMutex.RUnlock()
	return smtpSettings{
		server:             SMTPServer,
		port:               SMTPPort,
		from:               SMTPFrom,
		username:           SMTPAccount,
		password:           SMTPToken,
		implicitTLS:        SMTPSSLEnabled || (SMTPPort == 465 && !SMTPStartTLSEnabled),
		startTLS:           SMTPStartTLSEnabled,
		insecureSkipVerify: SMTPInsecureSkipVerify,
		forceLogin:         SMTPForceAuthLogin,
	}
}

func generateMessageID(from string) (string, error) {
	_, domain, ok := strings.Cut(from, "@")
	if !ok {
		return "", fmt.Errorf("invalid SMTP account")
	}
	return fmt.Sprintf("<%d.%s@%s>", time.Now().UnixNano(), GetRandomString(12), domain), nil
}

func (s smtpSettings) newClient(addr string) (*smtp.Client, error) {
	deadline := time.Now().Add(smtpOperationTimeout)
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()

	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, wrapSMTPStageError("connect", err)
	}
	if err := conn.SetDeadline(deadline); err != nil {
		_ = conn.Close()
		return nil, wrapSMTPStageError("deadline setup", err)
	}

	config := &tls.Config{
		ServerName:         s.server,
		InsecureSkipVerify: s.insecureSkipVerify, // #nosec G402 -- admin-controlled SMTP compatibility option.
	}
	if s.implicitTLS {
		tlsConn := tls.Client(conn, config)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return nil, wrapSMTPStageError("implicit TLS handshake", err)
		}
		client, err := smtp.NewClient(tlsConn, s.server)
		if err != nil {
			_ = tlsConn.Close()
			return nil, wrapSMTPStageError("greeting", err)
		}
		return client, nil
	}

	client, err := smtp.NewClient(conn, s.server)
	if err != nil {
		_ = conn.Close()
		return nil, wrapSMTPStageError("greeting", err)
	}

	if s.startTLS {
		if err := client.Hello("localhost"); err != nil {
			_ = client.Close()
			return nil, wrapSMTPStageError("STARTTLS negotiation", err)
		}
		startTLSSupported, _ := client.Extension("STARTTLS")
		if !startTLSSupported {
			_ = client.Close()
			return nil, fmt.Errorf("SMTP STARTTLS unavailable")
		}
		if err := client.StartTLS(config); err != nil {
			_ = client.Close()
			return nil, wrapSMTPStageError("STARTTLS handshake", err)
		}
	}

	return client, nil
}

func SendEmail(subject string, receiver string, content string) error {
	return sendEmailWithBodies(subject, receiver, content, "", "text/html; charset=UTF-8", []byte(content))
}

// SendEmailWithAlternative sends matching plain-text and HTML bodies as a
// multipart/alternative message. Existing callers can keep using SendEmail
// when only an HTML body is available.
func SendEmailWithAlternative(subject string, receiver string, htmlContent string, textContent string) error {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	parts := []struct {
		contentType string
		content     string
	}{
		{contentType: "text/plain; charset=UTF-8", content: textContent},
		{contentType: "text/html; charset=UTF-8", content: htmlContent},
	}
	for _, part := range parts {
		header := textproto.MIMEHeader{}
		header.Set("Content-Type", part.contentType)
		header.Set("Content-Transfer-Encoding", "8bit")
		partWriter, err := writer.CreatePart(header)
		if err != nil {
			return fmt.Errorf("create email body: %w", err)
		}
		if _, err := partWriter.Write([]byte(part.content)); err != nil {
			return fmt.Errorf("write email body: %w", err)
		}
	}
	if err := writer.Close(); err != nil {
		return fmt.Errorf("close email body: %w", err)
	}
	return sendEmailWithBodies(
		subject,
		receiver,
		htmlContent,
		textContent,
		fmt.Sprintf("multipart/alternative; boundary=%q", writer.Boundary()),
		body.Bytes(),
	)
}

func sendEmailWithBodies(subject, receiver, htmlContent, textContent, smtpContentType string, smtpBody []byte) error {
	OptionMapRWMutex.RLock()
	provider := OptionMap["EmailProvider"]
	resendKey := OptionMap["ResendApiKey"]
	resendFrom := OptionMap["ResendFrom"]
	systemName := SystemName
	OptionMapRWMutex.RUnlock()
	// One selector controls delivery. Never fall back to a second provider:
	// a failed response does not prove that the first provider did not send.
	switch provider {
	case "resend":
		return sendResendEmail(resendKey, resendFrom, systemName, subject, receiver, htmlContent, textContent)
	case "", "smtp": // Preserve existing installations without a selector.
	default:
		return NewMessage("Email sending method must be SMTP or Resend")
	}
	return sendEmailMessage(systemName, subject, receiver, smtpContentType, smtpBody)
}

func sendEmailMessage(systemName, subject, receiver, contentType string, body []byte) error {
	settings := smtpSettingsSnapshot()
	if settings.from == "" { // for compatibility
		settings.from = settings.username
	}
	id, err := generateMessageID(settings.from)
	if err != nil {
		return err
	}
	if settings.server == "" && settings.username == "" {
		return NewMessage("SMTP server is not configured")
	}
	encodedSubject := fmt.Sprintf("=?UTF-8?B?%s?=", base64.StdEncoding.EncodeToString([]byte(subject)))
	header := []byte(fmt.Sprintf("To: %s\r\n"+
		"From: %s <%s>\r\n"+
		"Subject: %s\r\n"+
		"Date: %s\r\n"+
		"Message-ID: %s\r\n"+ // 添加 Message-ID 头
		"MIME-Version: 1.0\r\n"+
		"Content-Type: %s\r\n\r\n",
		receiver, systemName, settings.from, encodedSubject, time.Now().Format(time.RFC1123Z), id, contentType))
	mail := make([]byte, 0, len(header)+len(body)+2)
	mail = append(mail, header...)
	mail = append(mail, body...)
	mail = append(mail, '\r', '\n')
	addr := fmt.Sprintf("%s:%d", settings.server, settings.port)
	client, err := settings.newClient(addr)
	if err != nil {
		return err
	}
	defer client.Close()
	if settings.username != "" && settings.password != "" {
		if err = client.Auth(&smtpAutoAuth{smtpSettings: settings}); err != nil {
			return wrapSMTPStageError("authentication", err)
		}
	}
	if err = client.Mail(settings.from); err != nil {
		return wrapSMTPStageError("MAIL FROM", err)
	}
	for receiver := range strings.SplitSeq(receiver, ";") {
		if err = client.Rcpt(receiver); err != nil {
			return wrapSMTPStageError("recipient", err)
		}
	}
	w, err := client.Data()
	if err != nil {
		return wrapSMTPStageError("DATA", err)
	}
	_, err = w.Write(mail)
	if err != nil {
		return wrapSMTPStageError("message body", err)
	}
	err = w.Close()
	if err != nil {
		return wrapSMTPStageError("message completion", err)
	}
	err = client.Quit()
	if err != nil {
		SysError(LogText("SMTP QUIT failed"))
		return wrapSMTPStageError("QUIT", err)
	}
	return nil
}
