import { Route, Routes } from 'react-router';
import { AuthProvider } from './auth/AuthContext';
import { RequireAuth } from './auth/RequireAuth';
import { Layout } from './components/Layout';
import { HomePage } from './pages/HomePage';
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
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="login" element={<LoginPage />} />
          <Route path="register" element={<RegisterPage />} />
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
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}
