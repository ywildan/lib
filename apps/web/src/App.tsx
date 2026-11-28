import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import type { Course, Meeting } from '@studyshelf/shared';
import { AuthProvider, useAuth } from './state/auth.js';
import { matchRoute, RouterProvider, useRouter } from './lib/router.js';
import { ToastProvider } from './components/ui/Toast.js';
import { AppShell } from './components/ui/AppShell.js';
import { AuthPage } from './pages/AuthPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { useI18n } from './i18n/index.js';
import { apiRequest } from './lib/api.js';

const CoursePage = lazy(() => import('./pages/CoursePage.js'));
const MeetingPage = lazy(() => import('./pages/MeetingPage.js'));
const ItemPreviewPage = lazy(() => import('./pages/ItemPreviewPage.js'));
const SearchPage = lazy(() => import('./pages/SearchPage.js'));
const DeadlinesPage = lazy(() => import('./pages/DeadlinesPage.js'));
const UploadDialog = lazy(() => import('./components/UploadDialog.js'));
const AiSettingsPanel = lazy(() => import('./components/AiSettingsPanel.js'));
const AiSidebar = lazy(() => import('./components/AiSidebar.js'));
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.js').then((m) => ({ default: m.SettingsPage }))
);

function AppRoutes() {
  const { user, loading } = useAuth();
  const { pathname, navigate } = useRouter();
  const { t } = useI18n();
  const [aiOpen, setAiOpen] = useState(false);
  const [pendingAiPrompt, setPendingAiPrompt] = useState<string | undefined>(undefined);
  const [sidebarCourses, setSidebarCourses] = useState<Course[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);
  const [uploadCtx, setUploadCtx] = useState<{
    course: Course;
    meetings: Meeting[];
    defaultMeetingNumber: number | null;
  } | null>(null);

  const loadSidebarCourses = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiRequest<{ courses: Course[] }>('/api/courses');
      setSidebarCourses(res.courses);
    } catch {
      // ignore
    }
  }, [user]);

  useEffect(() => {
    void loadSidebarCourses();
  }, [loadSidebarCourses]);

  useEffect(() => {
    if (user && (pathname === '/login' || pathname === '/signup')) {
      navigate('/', { replace: true });
    }
  }, [user, pathname, navigate]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-app text-secondary">
        {t('common.loading')}
      </div>
    );
  }

  if (!user) {
    if (pathname === '/signup') {
      return <AuthPage mode="signup" />;
    }
    return <AuthPage mode="login" />;
  }

  const courseMatch = matchRoute('/courses/:id', pathname);
  const meetingMatch = matchRoute('/courses/:id/m/:n', pathname);
  const itemMatch = matchRoute('/items/:id', pathname);

  const handleRetryExtract = async (itemId: string) => {
    await apiRequest(`/api/items/${itemId}/retry`, { method: 'POST' });
    setRefreshTick((v) => v + 1);
  };

  let pageContent: React.ReactNode;
  if (itemMatch) {
    pageContent = (
      <ItemPreviewPage
        key={`${itemMatch.id}-${refreshTick}`}
        itemId={itemMatch.id}
        onAskAiWithPrompt={(prompt) => {
          if (prompt) setPendingAiPrompt(prompt);
          setAiOpen(true);
        }}
      />
    );
  } else if (meetingMatch) {
    pageContent = (
      <MeetingPage
        key={`${meetingMatch.id}-${meetingMatch.n}-${refreshTick}`}
        courseId={meetingMatch.id}
        meetingNumber={Number.parseInt(meetingMatch.n, 10) || 0}
        onOpenUpload={(course, meetings, defaultMeetingNumber) =>
          setUploadCtx({ course, meetings, defaultMeetingNumber })
        }
        onRetryExtract={(id) => void handleRetryExtract(id)}
        onAskAiSummarize={() => {
          setPendingAiPrompt(
            'Summarize this meeting clearly with overview, key concepts, examples, connections to other weeks, and 3 self-check questions.'
          );
          setAiOpen(true);
        }}
      />
    );
  } else if (courseMatch) {
    pageContent = (
      <CoursePage
        key={`${courseMatch.id}-${refreshTick}`}
        courseId={courseMatch.id}
        onOpenUpload={(course, meetings, defaultMeetingNumber) =>
          setUploadCtx({ course, meetings, defaultMeetingNumber })
        }
        onRetryExtract={(id) => void handleRetryExtract(id)}
        onCourseChanged={() => void loadSidebarCourses()}
      />
    );
  } else if (pathname === '/search') {
    pageContent = <SearchPage />;
  } else if (pathname === '/deadlines') {
    pageContent = <DeadlinesPage />;
  } else if (pathname === '/settings' || pathname === '/settings/general') {
    pageContent = <SettingsPage activeTab="general" aiTabSlot={<AiSettingsPanel />} />;
  } else if (pathname === '/settings/ai') {
    pageContent = <SettingsPage activeTab="ai" aiTabSlot={<AiSettingsPanel />} />;
  } else if (pathname === '/settings/data') {
    pageContent = <SettingsPage activeTab="data" aiTabSlot={<AiSettingsPanel />} />;
  } else if (pathname === '/settings/account') {
    pageContent = <SettingsPage activeTab="account" aiTabSlot={<AiSettingsPanel />} />;
  } else {
    pageContent = (
      <DashboardPage onCoursesLoaded={(crs) => setSidebarCourses(crs)} />
    );
  }

  return (
    <AppShell
      courses={sidebarCourses}
      aiOpen={aiOpen}
      onToggleAi={() => setAiOpen((v) => !v)}
      onOpenSearch={() => navigate('/search')}
      aiSidebarSlot={
        <Suspense fallback={null}>
          <AiSidebar
            open={aiOpen}
            onClose={() => setAiOpen(false)}
            pendingPrompt={pendingAiPrompt}
            onConsumePendingPrompt={() => setPendingAiPrompt(undefined)}
          />
        </Suspense>
      }
    >
      <Suspense
        fallback={
          <div className="p-8 text-center text-sm text-secondary">
            {t('common.loading')}
          </div>
        }
      >
        {pageContent}
        {uploadCtx && (
          <UploadDialog
            open={Boolean(uploadCtx)}
            onClose={() => setUploadCtx(null)}
            course={uploadCtx.course}
            meetings={uploadCtx.meetings}
            defaultMeetingNumber={uploadCtx.defaultMeetingNumber}
            onUploaded={(lastMeetingNumber) => {
              setRefreshTick((v) => v + 1);
              if (lastMeetingNumber !== null) {
                navigate(`/courses/${uploadCtx.course.id}/m/${lastMeetingNumber}`);
              }
            }}
          />
        )}
      </Suspense>
    </AppShell>
  );
}

export function App() {
  return (
    <RouterProvider>
      <AuthProvider>
        <ToastProvider>
          <AppRoutes />
        </ToastProvider>
      </AuthProvider>
    </RouterProvider>
  );
}
