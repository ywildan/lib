import React, { useEffect, useState } from 'react';
import type { Course, Item } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.js';
import { CourseFormModal } from '../components/CourseFormModal.js';
import { Icon } from '../components/ui/Icons.js';

export function DashboardPage({
  onCoursesLoaded,
}: {
  onCoursesLoaded?: (courses: Course[]) => void;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const [courses, setCourses] = useState<Course[]>([]);
  const [deadlines, setDeadlines] = useState<Item[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);

  const loadData = async (includeArchived: boolean) => {
    setLoading(true);
    try {
      const [crsRes, dlRes] = await Promise.all([
        apiRequest<{ courses: Course[] }>(
          `/api/courses?includeArchived=${includeArchived ? 'true' : 'false'}`
        ),
        apiRequest<{
          groups: {
            overdue: Item[];
            today: Item[];
            thisWeek: Item[];
            later: Item[];
          };
        }>('/api/deadlines'),
      ]);
      setCourses(crsRes.courses);
      onCoursesLoaded?.(crsRes.courses);
      setDeadlines([
        ...dlRes.groups.overdue,
        ...dlRes.groups.today,
        ...dlRes.groups.thisWeek,
      ].slice(0, 6));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData(showArchived);
  }, [showArchived]);

  return (
    <div className="max-w-6xl mx-auto space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-primary">{t('dashboard.title')}</h1>
          <p className="text-sm text-secondary mt-0.5">{t('dashboard.subtitle')}</p>
        </div>

        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm text-secondary cursor-pointer min-h-touch">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="w-4 h-4 accent-accent rounded"
            />
            <span>{t('dashboard.showArchived')}</span>
          </label>

          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="min-h-touch px-4 py-2 rounded-xl bg-accent text-accent-fg text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-accent-hover"
          >
            <Icon name="plus" className="w-4 h-4" />
            <span>{t('dashboard.newCourse')}</span>
          </button>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((k) => (
            <div
              key={k}
              className="h-44 rounded-2xl bg-surface border border-border animate-pulse p-5"
            />
          ))}
        </div>
      ) : courses.length === 0 ? (
        <div className="rounded-2xl bg-surface border border-border p-10 text-center space-y-3">
          <h2 className="text-lg font-bold text-primary">{t('dashboard.emptyTitle')}</h2>
          <p className="text-sm text-secondary max-w-md mx-auto">
            {t('dashboard.emptyBody')}
          </p>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="min-h-touch px-5 py-2.5 rounded-xl bg-accent text-accent-fg text-sm font-semibold inline-flex items-center gap-1.5"
          >
            <Icon name="plus" className="w-4 h-4" />
            <span>{t('dashboard.newCourse')}</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Course Cards Grid */}
          <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4 content-start">
            {courses.map((course) => (
              <Link
                key={course.id}
                to={`/courses/${course.id}`}
                className="group rounded-2xl bg-surface border border-border hover:border-border-strong p-5 flex flex-col justify-between gap-4 shadow-sm transition-colors"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-secondary">
                      <span
                        className="w-3 h-3 rounded-full"
                        style={{ backgroundColor: course.color }}
                        aria-hidden="true"
                      />
                      {course.code || course.semester || 'COURSE'}
                    </span>
                    {course.archived ? (
                      <span className="px-2 py-0.5 rounded text-xs font-semibold bg-subtle text-muted">
                        {t('course.archivedBadge')}
                      </span>
                    ) : course.currentMeetingNumber ? (
                      <span className="px-2 py-0.5 rounded text-xs font-semibold bg-accent-soft text-accent">
                        {t('course.currentMeeting', { n: course.currentMeetingNumber })}
                      </span>
                    ) : null}
                  </div>

                  <h2 className="text-lg font-bold text-primary group-hover:text-accent">
                    {course.name}
                  </h2>
                  {(course.lecturer || course.semester) && (
                    <p className="text-xs text-secondary mt-0.5">
                      {[course.lecturer, course.semester].filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-border space-y-1.5 text-xs">
                  {course.nextDeadline ? (
                    <div className="flex items-center gap-1.5 text-warning font-semibold">
                      <Icon name="clock" className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {t('course.nextDeadline', { title: course.nextDeadline.title })} (
                        {new Date(course.nextDeadline.dueAt).toLocaleDateString()})
                      </span>
                    </div>
                  ) : null}

                  <div className="flex items-center gap-1.5 text-secondary">
                    <Icon name="file" className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      {course.lastUpload
                        ? t('course.lastUpload', { title: course.lastUpload.title })
                        : t('course.noUploadsYet')}
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>

          {/* Upcoming Deadlines Column */}
          <section className="rounded-2xl bg-surface border border-border p-5 h-fit space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-primary">
                {t('dashboard.upcomingDeadlines')}
              </h2>
              <Link
                to="/deadlines"
                className="text-xs font-semibold text-accent hover:underline"
              >
                {t('dashboard.viewAllDeadlines')}
              </Link>
            </div>

            {deadlines.length === 0 ? (
              <p className="text-sm text-secondary">{t('dashboard.noDeadlines')}</p>
            ) : (
              <ul className="space-y-2.5">
                {deadlines.map((dl) => {
                  const isLate =
                    dl.dueAt &&
                    dl.status !== 'submitted' &&
                    dl.status !== 'graded' &&
                    new Date(dl.dueAt).getTime() < Date.now();
                  return (
                    <li
                      key={dl.id}
                      className="p-3 rounded-xl bg-app border border-border space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-secondary truncate">
                          {dl.courseCode || dl.courseName}
                        </span>
                        {dl.dueAt && (
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              isLate ? 'text-danger' : 'text-warning'
                            }`}
                          >
                            <Icon
                              name={isLate ? 'alert' : 'clock'}
                              className="w-3.5 h-3.5"
                            />
                            {new Date(dl.dueAt).toLocaleDateString()}
                          </span>
                        )}
                      </div>
                      <Link
                        to={`/items/${dl.id}`}
                        className="block text-sm font-semibold text-primary hover:text-accent truncate"
                      >
                        {dl.title}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      <CourseFormModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={(created) => {
          navigate(`/courses/${created.id}`);
        }}
      />
    </div>
  );
}
