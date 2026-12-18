package controller

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/stripe/stripe-go/v81"
	"github.com/stripe/stripe-go/v81/webhook"
)

func TestStripeExpiredWebhookBindsLocalOrderToSession(t *testing.T) {
	for _, kind := range []string{"topup", "subscription"} {
		t.Run(kind, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			require.NoError(t, db.AutoMigrate(&model.TopUp{}, &model.SubscriptionOrder{}))
			confirmPaymentComplianceForTest(t)
			apiSecret, webhookSecret, priceID := setting.StripeApiSecret, setting.StripeWebhookSecret, setting.StripePriceId
			setting.StripeApiSecret, setting.StripeWebhookSecret, setting.StripePriceId = "sk_test_webhook", "whsec_test_webhook", "price_test"
			t.Cleanup(func() {
				setting.StripeApiSecret, setting.StripeWebhookSecret, setting.StripePriceId = apiSecret, webhookSecret, priceID
			})

			const sessionID = "cs_test_server_created"
			tradeNo := stripeTradeNo(sessionID)
			const forgedTradeNo = "ref_other_pending_order"
			if kind == "topup" {
				require.NoError(t, db.Create(&[]model.TopUp{
					{TradeNo: tradeNo, PaymentProvider: model.PaymentProviderStripe, Status: common.TopUpStatusPending},
					{TradeNo: forgedTradeNo, PaymentProvider: model.PaymentProviderStripe, Status: common.TopUpStatusPending},
				}).Error)
			} else {
				require.NoError(t, db.Create(&[]model.SubscriptionOrder{
					{TradeNo: tradeNo, PaymentProvider: model.PaymentProviderStripe, Status: common.TopUpStatusPending},
					{TradeNo: forgedTradeNo, PaymentProvider: model.PaymentProviderStripe, Status: common.TopUpStatusPending},
				}).Error)
			}
			engine := gin.New()
			engine.POST("/stripe/webhook", StripeWebhook)
			for _, event := range []struct {
				sessionID string
				status    string
			}{
				{sessionID: "", status: common.TopUpStatusPending},
				{sessionID: sessionID, status: common.TopUpStatusExpired},
			} {
				payload, err := common.Marshal(map[string]any{
					"id": "evt_test_expired", "type": string(stripe.EventTypeCheckoutSessionExpired),
					"data": map[string]any{"object": map[string]any{
						"id": event.sessionID, "status": "expired", "client_reference_id": forgedTradeNo,
					}},
				})
				require.NoError(t, err)
				signed := webhook.GenerateTestSignedPayload(&webhook.UnsignedPayload{Payload: payload, Secret: setting.StripeWebhookSecret})
				request := httptest.NewRequest(http.MethodPost, "/stripe/webhook", bytes.NewReader(payload))
				request.Header.Set("Stripe-Signature", signed.Header)
				response := httptest.NewRecorder()
				engine.ServeHTTP(response, request)
				require.Equal(t, http.StatusOK, response.Code)
				var statuses []struct {
					TradeNo string
					Status  string
				}
				query := db.Model(&model.TopUp{})
				if kind == "subscription" {
					query = db.Model(&model.SubscriptionOrder{})
				}
				require.NoError(t, query.Order("id asc").Find(&statuses).Error)
				require.Len(t, statuses, 2)
				assert.Equal(t, event.status, statuses[0].Status)
				assert.Equal(t, common.TopUpStatusPending, statuses[1].Status)
			}
		})
	}
}

func TestStripeCheckoutCreationRejectsIncompleteProviderResponse(t *testing.T) {
	for _, response := range []string{`{"id":"cs_test"}`, `{"url":"https://checkout.stripe.com/test"}`} {
		t.Run(response, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(response))
			}))
			t.Cleanup(server.Close)
			previous := stripe.GetBackend(stripe.APIBackend)
			stripe.SetBackend(stripe.APIBackend, stripe.GetBackendWithConfig(stripe.APIBackend, &stripe.BackendConfig{URL: stripe.String(server.URL), HTTPClient: server.Client()}))
			t.Cleanup(func() { stripe.SetBackend(stripe.APIBackend, previous) })
			checkout, err := createStripeTopUpSession(tenantStripeConfig{ApiSecret: "sk_test_local", PriceId: "price_wallet"}, "", "", 1, "https://example.com/ok", "https://example.com/cancel", nil)
			require.ErrorContains(t, err, "incomplete Checkout Session")
			assert.Nil(t, checkout)
		})
	}
}
