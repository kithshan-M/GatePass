import { Route, Routes } from 'react-router';
import { AuthProvider } from './auth/AuthContext';
import { RequireAuth } from './auth/RequireAuth';
import { Layout } from './components/Layout';
import { I18nProvider } from './i18n';
import { AuditLogPage } from './pages/AuditLogPage';
import { AdminPayoutsPage } from './pages/AdminPayoutsPage';
import { AccountPage } from './pages/AccountPage';
import { ConfirmEmailPage, VerifyEmailPage } from './pages/EmailLinkPages';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { PayoutsPage } from './pages/PayoutsPage';
import { PromoCodesPage } from './pages/PromoCodesPage';
import { ClaimTicketPage } from './pages/ClaimTicketPage';
import { SimulatedOnboardingPage } from './pages/SimulatedOnboardingPage';
import { CatalogPage } from './pages/CatalogPage';
import { CheckInPage } from './pages/CheckInPage';
import { EventReportPage } from './pages/EventReportPage';
import { ReportsPage } from './pages/ReportsPage';
import { HomePage } from './pages/HomePage';
import { OrderPage } from './pages/OrderPage';
import { TicketPage } from './pages/TicketPage';
import { TicketsPage } from './pages/TicketsPage';
import { OrdersPage } from './pages/OrdersPage';
import { OrgEventPage } from './pages/OrgEventPage';
import { OrgEventsPage } from './pages/OrgEventsPage';
import { PublicEventPage } from './pages/PublicEventPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OrgPage } from './pages/OrgPage';
import { OrgsPage } from './pages/OrgsPage';
import { RegisterPage } from './pages/RegisterPage';
import { VenuePage } from './pages/VenuePage';
import { VenuesPage } from './pages/VenuesPage';

export function App() {
  return (
    <AuthProvider>
      <I18nProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<HomePage />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
            <Route path="verify-email" element={<VerifyEmailPage />} />
            <Route path="confirm-email" element={<ConfirmEmailPage />} />
            <Route path="claim-ticket" element={<ClaimTicketPage />} />
            <Route
              path="account"
              element={
                <RequireAuth>
                  <AccountPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs"
              element={
                <RequireAuth>
                  <OrgsPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId"
              element={
                <RequireAuth>
                  <OrgPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/venues"
              element={
                <RequireAuth>
                  <VenuesPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/venues/:venueId"
              element={
                <RequireAuth>
                  <VenuePage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/events"
              element={
                <RequireAuth>
                  <OrgEventsPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/events/:eventId"
              element={
                <RequireAuth>
                  <OrgEventPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/reports"
              element={
                <RequireAuth>
                  <ReportsPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/promo-codes"
              element={
                <RequireAuth>
                  <PromoCodesPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/audit"
              element={
                <RequireAuth>
                  <AuditLogPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/payouts"
              element={
                <RequireAuth>
                  <PayoutsPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/payouts/simulated-onboarding"
              element={
                <RequireAuth>
                  <SimulatedOnboardingPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/events/:eventId/report"
              element={
                <RequireAuth>
                  <EventReportPage />
                </RequireAuth>
              }
            />
            <Route
              path="orgs/:orgId/events/:eventId/check-in"
              element={
                <RequireAuth>
                  <CheckInPage />
                </RequireAuth>
              }
            />
            <Route
              path="orders"
              element={
                <RequireAuth>
                  <OrdersPage />
                </RequireAuth>
              }
            />
            <Route
              path="orders/:orderId"
              element={
                <RequireAuth>
                  <OrderPage />
                </RequireAuth>
              }
            />
            <Route
              path="tickets"
              element={
                <RequireAuth>
                  <TicketsPage />
                </RequireAuth>
              }
            />
            <Route
              path="tickets/:ticketId"
              element={
                <RequireAuth>
                  <TicketPage />
                </RequireAuth>
              }
            />
            <Route
              path="admin/payouts"
              element={
                <RequireAuth>
                  <AdminPayoutsPage />
                </RequireAuth>
              }
            />
            <Route path="events" element={<CatalogPage />} />
            <Route path="events/:eventId" element={<PublicEventPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </I18nProvider>
    </AuthProvider>
  );
}
