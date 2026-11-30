import { RequirementsView } from './pages/lists.tsx';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import './styles.css';
import { AppLayout } from './components/Layout.tsx';
import { Toaster } from './components/toast.tsx';
import { ApiError } from './lib/api.ts';
import { ConsentPage, DevicePage, LoginPage } from './pages/auth.tsx';
import { IdeasPage } from './pages/Ideas.tsx';
import { IdeaPage } from './pages/Idea.tsx';
import { BoardPage, GanttPage } from './pages/Aggregate.tsx';
import { MinePage } from './pages/Mine.tsx';
import { TopicPage } from './pages/Topic.tsx';
import { UnclassifiedPage } from './pages/Unclassified.tsx';
import { RequirementPage } from './pages/Requirement.tsx';
import { TaskPage } from './pages/Task.tsx';
import { TagPage } from './pages/Tag.tsx';
import { NotFoundPage, SearchPage } from './pages/misc.tsx';
import { SettingsPage } from './pages/Settings.tsx';

const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
      refetchOnWindowFocus: true,
      staleTime: 5_000,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/device" element={<DevicePage />} />
          <Route path="/oauth/consent" element={<ConsentPage />} />
          <Route element={<AppLayout />}>
            <Route index element={<Navigate to="/mine" replace />} />
            <Route path="/ideas" element={<IdeasPage />} />
            <Route path="/ideas/:id" element={<IdeaPage />} />
            <Route path="/board" element={<BoardPage />} />
            <Route path="/gantt" element={<GanttPage />} />
            <Route path="/mine" element={<MinePage />} />
            <Route path="/topics/:id" element={<TopicPage />} />
            <Route path="/unclassified" element={<UnclassifiedPage />} />
            <Route path="/requirements" element={<RequirementsView topic={null} all />} />
            <Route path="/requirements/:id" element={<RequirementPage />} />
            <Route path="/tasks/:id" element={<TaskPage />} />
            <Route path="/tags/:id" element={<TagPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
      <Toaster />
    </QueryClientProvider>
  </StrictMode>,
);
