import { createBrowserRouter, Navigate, type RouteObject } from 'react-router'
import { PublicOnly, RequireAuth, RequirePermission } from './auth/RouteGuards'
import { AppLayout } from './layout/AppLayout'
import { AuthLayout } from './layout/AuthLayout'
import type { RouteHandle } from './layout/pageWidth'
import { StartingUp } from './layout/StartingUp'
import { HomePage } from './pages/HomePage'
import { LoginPage } from './pages/LoginPage'
import { RegisterPage } from './pages/RegisterPage'

// Home and signing in are in the main bundle; every other page is its own file, loaded when it's first
// opened (the router keeps the current page on screen meanwhile), so the first load stays small.
export const routes: RouteObject[] = [
  {
    HydrateFallback: StartingUp,
    element: <PublicOnly />,
    children: [
      {
        element: <AuthLayout />,
        children: [
          { path: '/login', element: <LoginPage /> },
          { path: '/register', element: <RegisterPage /> },
          { path: '/verify-email', lazy: async () => ({ Component: (await import('./pages/VerifyEmailPage')).VerifyEmailPage }) },
          { path: '/forgot-password', lazy: async () => ({ Component: (await import('./pages/ForgotPasswordPage')).ForgotPasswordPage }) },
        ],
      },
    ],
  },
  // The privacy policy and the terms of use are public, so they can be read before registering.
  {
    HydrateFallback: StartingUp,
    path: '/privacy',
    lazy: async () => ({ Component: (await import('./pages/PrivacyPage')).PrivacyPage }),
  },
  {
    HydrateFallback: StartingUp,
    path: '/terms',
    lazy: async () => ({ Component: (await import('./pages/TermsPage')).TermsPage }),
  },
  // The invitation and password reset links work signed in or not: both sign in as that link's user.
  {
    HydrateFallback: StartingUp,
    element: <AuthLayout />,
    children: [
      { path: '/invite/:token', lazy: async () => ({ Component: (await import('./pages/AcceptInvitationPage')).AcceptInvitationPage }) },
      { path: '/reset-password', lazy: async () => ({ Component: (await import('./pages/ResetPasswordPage')).ResetPasswordPage }) },
    ],
  },
  {
    HydrateFallback: StartingUp,
    element: <RequireAuth />,
    children: [
      {
        element: <AppLayout />,
        // Content width per page: 'wide' for screens with tables and overviews, 'normal' (default) for text and forms.
        children: [
          { path: '/', element: <HomePage />, handle: { width: 'wide' } satisfies RouteHandle },
          { path: '/items', lazy: async () => ({ Component: (await import('./pages/items/ItemsPage')).ItemsPage }), handle: { width: 'wide' } satisfies RouteHandle },
          { path: '/items/:id', lazy: async () => ({ Component: (await import('./pages/items/ItemDetailPage')).ItemDetailPage }), handle: { width: 'wide' } satisfies RouteHandle },
          { path: '/orders', lazy: async () => ({ Component: (await import('./pages/orders/OrdersPage')).OrdersPage }), handle: { width: 'wide' } satisfies RouteHandle },
          { path: '/receipts', lazy: async () => ({ Component: (await import('./pages/receipts/ReceiptsPage')).ReceiptsPage }), handle: { width: 'wide' } satisfies RouteHandle },
          { path: '/receipts/new', lazy: async () => ({ Component: (await import('./pages/receipts/NewReceiptPage')).NewReceiptPage }) },
          { path: '/channels', lazy: async () => ({ Component: (await import('./pages/channels/ChannelsPage')).ChannelsPage }), handle: { width: 'wide' } satisfies RouteHandle },
          {
            // Admins and managers (SPEC 11.2).
            element: <RequirePermission permission="manage" />,
            children: [
              { path: '/items/import', lazy: async () => ({ Component: (await import('./pages/items/ImportPage')).ImportPage }), handle: { width: 'wide' } satisfies RouteHandle },
              { path: '/reports', lazy: async () => ({ Component: (await import('./pages/reports/ReportsPage')).ReportsPage }), handle: { width: 'wide' } satisfies RouteHandle },
              { path: '/channels/:id/import', lazy: async () => ({ Component: (await import('./pages/channels/ProductImportPage')).ProductImportPage }), handle: { width: 'wide' } satisfies RouteHandle },
            ],
          },
          {
            // Only the platform's owner (SPEC 11.8).
            element: <RequirePermission permission="platform" />,
            children: [
              { path: '/platform', lazy: async () => ({ Component: (await import('./pages/platform/PlatformPage')).PlatformPage }), handle: { width: 'wide' } satisfies RouteHandle },
              { path: '/platform/feedback', lazy: async () => ({ Component: (await import('./pages/platform/PlatformPage')).PlatformPage }), handle: { width: 'wide' } satisfies RouteHandle },
            ],
          },
          { path: '/settings', element: <Navigate to="/settings/company" replace /> },
          { path: '/settings/:section', lazy: async () => ({ Component: (await import('./pages/settings/SettingsPage')).SettingsPage }) },
        ],
      },
    ],
  },
  // Development only: every animation running all the time. Not part of the production build.
  ...(import.meta.env.DEV
    ? [{ path: '/dev/animacije', lazy: async () => ({ Component: (await import('./pages/dev/AnimationsPage')).AnimationsPage }) }]
    : []),
  { path: '*', element: <Navigate to="/" replace /> },
]

export const router = createBrowserRouter(routes)
