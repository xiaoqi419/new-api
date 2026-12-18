import { zodResolver } from '@hookform/resolvers/zod'
import { Link } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { z } from 'zod'

import { ClickCaptchaDialog } from '@/components/click-captcha-dialog'
import { Loader2 } from '@/components/icons'
import { PasswordInput } from '@/components/password-input'
import {
  PasswordConfirmationStatus,
  PasswordStrength,
} from '@/components/password-strength'
import { Turnstile } from '@/components/turnstile'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { register } from '@/features/auth/api'
import { AuthCapsuleCanvas } from '@/features/auth/components/auth-capsule-canvas'
import {
  AuthDivider,
  authInputClassName,
  authSecondaryButtonClassName,
  authSubmitClassName,
} from '@/features/auth/components/auth-card'
import { AuthTabs } from '@/features/auth/components/auth-tabs'
import { OAuthProviders } from '@/features/auth/components/oauth-providers'
import { WeChatLoginDialog } from '@/features/auth/components/wechat-login-dialog'
import { registerFormSchema } from '@/features/auth/constants'
import { useAuthRedirect } from '@/features/auth/hooks/use-auth-redirect'
import {
  toCaptchaQuery,
  useClickCaptchaEnabled,
} from '@/features/auth/hooks/use-click-captcha'
import { useEmailVerification } from '@/features/auth/hooks/use-email-verification'
import { useTurnstile } from '@/features/auth/hooks/use-turnstile'
import { hasOAuthProviders } from '@/features/auth/lib/oauth'
import {
  getAffiliateCode,
  saveAffiliateCode,
} from '@/features/auth/lib/storage'
import type { ClickCaptchaSolution } from '@/features/auth/types'
import { useStatus } from '@/hooks/use-status'
/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { handleServerError } from '@/lib/handle-server-error'
import { AuthOperationError } from '@/lib/secure-verification'
import { createServerError } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

export function SignUpForm({
  className,
  ...props
}: React.HTMLAttributes<HTMLFormElement>) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [verificationCode, setVerificationCode] = useState('')
  const [isWeChatDialogOpen, setIsWeChatDialogOpen] = useState(false)
  // One dialog serves both the submit and the send-code button, so the
  // pending action has to be remembered while the puzzle is on screen.
  const [captchaAction, setCaptchaAction] = useState<
    'register' | 'send-code' | null
  >(null)

  const { status } = useStatus()
  const {
    isTurnstileEnabled,
    turnstileReady,
    turnstileWidgetKey,
    turnstileProps,
    consumeTurnstileToken,
  } = useTurnstile()
  const isClickCaptchaEnabled = useClickCaptchaEnabled()
  const { redirectToLogin } = useAuthRedirect()
  const {
    isSending: isSendingCode,
    secondsLeft,
    isActive,
    sendCode,
  } = useEmailVerification(consumeTurnstileToken)

  const form = useForm<z.infer<typeof registerFormSchema>>({
    resolver: zodResolver(registerFormSchema),
    defaultValues: {
      username: '',
      email: '',
      password: '',
      confirmPassword: '',
    },
  })
  const passwordValue = useWatch({ control: form.control, name: 'password' })
  const confirmationValue = useWatch({
    control: form.control,
    name: 'confirmPassword',
  })

  const emailValue = useWatch({ control: form.control, name: 'email' })
  const registrationEnabled =
    status?.register_enabled ?? status?.data?.register_enabled ?? true
  const passwordRegisterEnabled =
    status?.password_register_enabled ??
    status?.data?.password_register_enabled ??
    true
  const emailVerificationRequired =
    status?.email_verification ?? status?.data?.email_verification ?? false
  const oauthRegisterEnabled =
    status?.oauth_register_enabled ??
    status?.data?.oauth_register_enabled ??
    true
  const hasWeChatLogin = Boolean(status?.wechat_login)

  useEffect(() => {
    const aff = new URLSearchParams(window.location.search).get('aff')?.trim()
    if (aff) {
      saveAffiliateCode(aff)
    }
  }, [])

  async function submitRegistration(
    data: z.infer<typeof registerFormSchema>,
    captchaSolution: ClickCaptchaSolution | null
  ) {
    if (
      !registrationEnabled ||
      !passwordRegisterEnabled ||
      isLoading ||
      isSendingCode
    ) {
      return
    }
    const turnstileToken = consumeTurnstileToken()
    if (turnstileToken === null) return

    setIsLoading(true)
    try {
      const res = await register({
        username: data.username,
        password: data.password,
        email: data.email || undefined,
        verification_code: verificationCode || undefined,
        aff_code: getAffiliateCode(),
        turnstile: turnstileToken,
        captcha: toCaptchaQuery(captchaSolution),
      })

      if (res?.success) {
        toast.success(t('Account created! Please sign in'))
        redirectToLogin()
      } else {
        handleServerError(createServerError(res, t('Failed to create account')))
      }
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error, t('Failed to create account'))
      )
    } finally {
      setIsLoading(false)
    }
  }

  function onSubmit(data: z.infer<typeof registerFormSchema>) {
    if (
      !registrationEnabled ||
      !passwordRegisterEnabled ||
      isLoading ||
      isSendingCode
    ) {
      return
    }
    // Validate email verification if required
    if (emailVerificationRequired) {
      if (!data.email) {
        toast.error(t('Please enter your email'))
        return
      }
      if (!verificationCode) {
        toast.error(t('Please enter the verification code'))
        return
      }
    }

    if (!turnstileReady) return

    // The captcha is asked for last: a challenge is spent on the first check
    // either way, so it is only worth showing once the form is otherwise ready.
    if (isClickCaptchaEnabled) {
      setCaptchaAction('register')
      return
    }
    void submitRegistration(data, null)
  }

  // Closing the dialog unmounts the puzzle, so a rejected attempt gets a
  // fresh image on the next try without any explicit reset.
  const handleCaptchaSolved = (solution: ClickCaptchaSolution) => {
    const action = captchaAction
    setCaptchaAction(null)
    if (action === 'send-code') {
      void sendVerificationCode(solution)
      return
    }
    void form.handleSubmit((data) => submitRegistration(data, solution))()
  }

  async function sendVerificationCode(captcha: ClickCaptchaSolution | null) {
    await sendCode(emailValue || '', captcha)
  }

  function handleSendVerificationCode() {
    if (
      !registrationEnabled ||
      !passwordRegisterEnabled ||
      isLoading ||
      isSendingCode ||
      isActive ||
      !turnstileReady
    ) {
      return
    }
    if (!emailValue) {
      toast.error(t('Please enter your email first'))
      return
    }
    if (isClickCaptchaEnabled) {
      setCaptchaAction('send-code')
      return
    }
    void sendVerificationCode(null)
  }

  if (!registrationEnabled) {
    return (
      <div className='grid gap-[18px]'>
        <Alert>
          <AlertDescription>
            {t('New user registration has been disabled by administrator')}
          </AlertDescription>
        </Alert>
        <Link
          to='/sign-in'
          className='text-primary text-center font-medium hover:underline'
        >
          {t('Sign in')}
        </Link>
      </div>
    )
  }

  let verificationCodeAction: ReactNode = t('Send code')
  if (isActive) {
    verificationCodeAction = t('Resend ({{seconds}}s)', {
      seconds: secondsLeft,
    })
  } else if (isSendingCode) {
    verificationCodeAction = <Loader2 className='h-4 w-4 animate-spin' />
  }

  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(onSubmit)}
        className={cn('grid gap-[18px]', className)}
        {...props}
      >
        {oauthRegisterEnabled && (
          <>
            <OAuthProviders
              status={status}
              disabled={isLoading}
              onWeChatLogin={
                hasWeChatLogin ? () => setIsWeChatDialogOpen(true) : undefined
              }
            />
            {passwordRegisterEnabled && hasOAuthProviders(status) && (
              <AuthDivider>{t('Or sign up with your account')}</AuthDivider>
            )}
          </>
        )}

        <AuthTabs active='sign-up' />

        {passwordRegisterEnabled ? (
          <>
            {/* Username Field */}
            <FormField
              control={form.control}
              name='username'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Username')}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t('Enter your username')}
                      className={authInputClassName}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Password Field */}
            <FormField
              control={form.control}
              name='password'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Password')}</FormLabel>
                  <FormControl describedBy='sign-up-password-strength'>
                    <PasswordInput
                      placeholder={t('Enter password (8–128 characters)')}
                      autoComplete='new-password'
                      className={authInputClassName}
                      {...field}
                    />
                  </FormControl>
                  <PasswordStrength
                    id='sign-up-password-strength'
                    value={passwordValue}
                  />
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Email Verification Section */}
            {emailVerificationRequired && (
              <>
                {/* Email Field */}
                <FormField
                  control={form.control}
                  name='email'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        {t('Email (required for verification)')}
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t('name@example.com')}
                          type='email'
                          className={authInputClassName}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Verification Code Field */}
                <div className='flex items-end gap-2'>
                  <div className='flex-1'>
                    <Input
                      placeholder={t('Verification code')}
                      value={verificationCode}
                      onChange={(e) => setVerificationCode(e.target.value)}
                      className={authInputClassName}
                    />
                  </div>
                  <Button
                    variant='outline'
                    type='button'
                    disabled={
                      isLoading ||
                      isSendingCode ||
                      isActive ||
                      !emailValue ||
                      !turnstileReady
                    }
                    onClick={handleSendVerificationCode}
                    className={cn(authSecondaryButtonClassName, 'px-[14px]')}
                  >
                    {verificationCodeAction}
                  </Button>
                </div>
              </>
            )}

            {/* Confirm Password Field */}
            <FormField
              control={form.control}
              name='confirmPassword'
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel>{t('Confirm password')}</FormLabel>
                  <FormControl describedBy='sign-up-password-confirmation-status'>
                    <PasswordInput
                      placeholder={t('Confirm password')}
                      autoComplete='new-password'
                      className={authInputClassName}
                      {...field}
                    />
                  </FormControl>
                  <PasswordConfirmationStatus
                    id='sign-up-password-confirmation-status'
                    password={passwordValue}
                    confirmation={confirmationValue}
                    hasFieldError={!!fieldState.error}
                  />
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Turnstile */}
            {isTurnstileEnabled && (
              <Turnstile key={turnstileWidgetKey} {...turnstileProps} />
            )}
          </>
        ) : (
          <Alert>
            <AlertDescription>
              {t(
                'Password registration has been disabled by administrator, please use third-party account verification'
              )}
            </AlertDescription>
          </Alert>
        )}

        {/* Submit Button */}
        {passwordRegisterEnabled && (
          <Button
            type='submit'
            className={authSubmitClassName}
            disabled={isLoading || isSendingCode || !turnstileReady}
          >
            <AuthCapsuleCanvas />
            <span className='auth-submit-content'>
              {isLoading ? <Loader2 className='h-4 w-4 animate-spin' /> : null}
              {t('Create account')}
            </span>
          </Button>
        )}
      </form>

      {isClickCaptchaEnabled && (
        <ClickCaptchaDialog
          open={captchaAction !== null}
          onOpenChange={(open) => {
            if (!open) setCaptchaAction(null)
          }}
          onSolved={handleCaptchaSolved}
        />
      )}

      {hasWeChatLogin && (
        <WeChatLoginDialog
          open={isWeChatDialogOpen}
          onOpenChange={setIsWeChatDialogOpen}
        />
      )}
    </Form>
  )
}
