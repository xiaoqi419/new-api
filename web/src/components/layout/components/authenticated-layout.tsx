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
import { CommandMenu } from '@/components/command-menu'
import { ModalAnnouncementDialog } from '@/components/notification-popover'
import { AnimatedOutlet } from '@/components/page-transition'
import { SkipToMain } from '@/components/skip-to-main'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { SearchProvider } from '@/context/search-provider'
import { LegalConsentGate } from '@/features/legal/legal-consent-gate'
import { useModalAnnouncements } from '@/hooks/use-modal-announcements'
import { usePromoBanner } from '@/hooks/use-promo-banner'
import { getCookie } from '@/lib/cookies'
import { PROMO_BANNER_HEIGHT } from '@/lib/promo-banner'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { AppHeader } from './app-header'
import { AppSidebar } from './app-sidebar'

type AuthenticatedLayoutProps = {
  children?: React.ReactNode
}

export function AuthenticatedLayout(props: AuthenticatedLayoutProps) {
  const defaultOpen = getCookie('sidebar_state') !== 'false'
  const { visible: promoVisible } = usePromoBanner()
  const modalAnnouncements = useModalAnnouncements()
  const signedIn = useAuthStore((s) => !!s.auth.user)
  // Unmount pages on sign-out, otherwise their queries refetch and toast "Session expired!" / "invalid access token"
  if (!signedIn) return null

  return (
    <SearchProvider>
      <SidebarProvider
        defaultOpen={defaultOpen}
        className='flex-col'
        style={
          promoVisible
            ? ({
                '--app-header-height': `calc(3rem + ${PROMO_BANNER_HEIGHT})`,
              } as React.CSSProperties)
            : undefined
        }
      >
        <SkipToMain />
        <LegalConsentGate />
        <ModalAnnouncementDialog
          open={modalAnnouncements.open}
          announcement={modalAnnouncements.activeAnnouncement}
          queuePosition={modalAnnouncements.queuePosition}
          queueSize={modalAnnouncements.queueSize}
          onCancel={modalAnnouncements.dismissActive}
          onAcknowledge={modalAnnouncements.acknowledgeActive}
        />
        <AppHeader />
        <div className='flex min-h-0 w-full flex-1'>
          <AppSidebar />
          <SidebarInset
            id='content'
            className={cn(
              '@container/content',
              'h-[calc(100svh-var(--app-header-height,0px))]',
              'min-h-0 overflow-hidden',
              'peer-data-[variant=inset]:h-[calc(100svh-var(--app-header-height,0px)-(var(--spacing)*4))]'
            )}
          >
            {props.children ?? <AnimatedOutlet />}
          </SidebarInset>
        </div>
      </SidebarProvider>
      <CommandMenu />
    </SearchProvider>
  )
}
