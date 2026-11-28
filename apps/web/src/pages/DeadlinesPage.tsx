import React, { useCallback, useEffect, useState } from 'react';
import type { Course, Item } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest } from '../lib/api.js';
import { Link } from '../lib/router.js';
import { useAuth } from '../state/auth.js';
import { Icon } from '../components/ui/Icons.js';

interface DeadlineGroups {
  overdue: Item[];
  today: Item[];
  thisWeek: Item[];
  later: Item[];
  unscheduled: Item[];
}

export default function DeadlinesPage() {
  const { t } = useI18n();
  const { settings } = useAuth();
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseFilter, setCourseFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [groups, setGroups] = useState<DeadlineGroups>({
    overdue: [],
    today: [],
    thisWeek: [],
    later: [],
    unscheduled: [],
  });
  const [loading, setLoading] = useState(true);

  const loadDeadlines = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (courseFilter) qs.set('courseId', courseFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (settings.timezone) qs.set('tz', settings.timezone);

      const [crsRes, dlRes] = await Promise.all([
        apiRequest<{ courses: Course[] }>('/api/courses'),
        apiRequest<{ groups: DeadlineGroups }>(`/api/deadlines?${qs.toString()}`),
      ]);
      setCourses(crsRes.courses);
      setGroups(dlRes.groups);
    } finally {
      setLoading(false);
    }
  }, [courseFilter, statusFilter, settings.timezone]);

  useEffect(() => {
    void loadDeadlines();
  }, [loadDeadlines]);

  const sections: Array<{
    key: keyof DeadlineGroups;
    title: string;
    badgeClass: string;
    icon: 'alert' | 'clock' | 'calendar';
  }> = [
    {
      key: 'overdue',
      title: t('deadlines.overdue'),
      badgeClass: 'bg-danger-soft text-danger border-danger',
      icon: 'alert',
    },
    {
      key: 'today',
      title: t('deadlines.today'),
      badgeClass: 'bg-warning-soft text-warning border-warning',
      icon: 'clock',
    },
    {
      key: 'thisWeek',
      title: t('deadlines.thisWeek'),
      badgeClass: 'bg-accent-soft text-accent border-accent',
      icon: 'calendar',
    },
    {
      key: 'later',
      title: t('deadlines.later'),
      badgeClass: 'bg-subtle text-secondary border-border',
      icon: 'calendar',
    },
    {
      key: 'unscheduled',
      title: t('deadlines.unscheduled'),
      badgeClass: 'bg-subtle text-muted border-border',
      icon: 'calendar',
    },
  ];

  const totalCount =
    groups.overdue.length +
    groups.today.length +
    groups.thisWeek.length +
    groups.later.length +
    groups.unscheduled.length;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-primary">{t('deadlines.title')}</h1>
          <p className="text-sm text-secondary mt-0.5">{t('deadlines.subtitle')}</p>
        </div>

        <a
          href="/api/deadlines.ics"
          download="studyshelf-deadlines.ics"
          className="min-h-touch px-4 py-2 rounded-xl border border-border bg-surface text-sm font-semibold text-primary inline-flex items-center gap-2 hover:bg-subtle"
        >
          <Icon name="download" className="w-4 h-4" />
          <span>{t('deadlines.exportIcs')}</span>
        </a>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 bg-surface border border-border rounded-xl p-3">
        <select
          aria-label={t('search.filterCourse')}
          value={courseFilter}
          onChange={(e) => setCourseFilter(e.target.value)}
          className="min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-sm text-primary"
        >
          <option value="">{t('deadlines.allCourses')}</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          aria-label={t('assignment.status')}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-sm text-primary"
        >
          <option value="">{t('deadlines.allStatuses')}</option>
          <option value="todo">{t('assignment.status.todo')}</option>
          <option value="in_progress">{t('assignment.status.in_progress')}</option>
          <option value="submitted">{t('assignment.status.submitted')}</option>
          <option value="graded">{t('assignment.status.graded')}</option>
        </select>
      </div>

      {loading ? (
        <div className="h-48 rounded-2xl bg-surface border border-border animate-pulse" />
      ) : totalCount === 0 ? (
        <div className="rounded-2xl bg-surface border border-border p-10 text-center text-sm text-secondary">
          {t('dashboard.noDeadlines')}
        </div>
      ) : (
        <div className="space-y-6">
          {sections.map((sec) => {
            const list = groups[sec.key];
            if (list.length === 0) return null;
            return (
              <section key={sec.key} className="space-y-2.5">
                <h2 className="text-sm font-bold uppercase tracking-wider flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs ${sec.badgeClass}`}
                  >
                    <Icon name={sec.icon} className="w-3.5 h-3.5" />
                    <span>
                      {sec.title} ({list.length})
                    </span>
                  </span>
                </h2>

                <div className="space-y-2">
                  {list.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl bg-surface border border-border p-4 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-secondary">
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: item.courseColor || '#4338CA' }}
                            aria-hidden="true"
                          />
                          <Link
                            to={`/courses/${item.courseId}`}
                            className="font-semibold hover:underline"
                          >
                            {item.courseName}
                          </Link>
                          <span>·</span>
                          <span>
                            {item.meetingNumber === 0
                              ? t('meeting.general')
                              : t('meeting.week', { n: item.meetingNumber ?? 1 })}
                          </span>
                        </div>
                        <Link
                          to={`/items/${item.id}`}
                          className="block font-bold text-base text-primary hover:text-accent"
                        >
                          {item.title}
                        </Link>
                        {item.dueAt && (
                          <div className="text-xs text-muted">
                            {new Date(item.dueAt).toLocaleString()}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {item.score && (
                          <span className="px-2.5 py-1 rounded-lg bg-success-soft text-success text-xs font-bold">
                            {item.score}
                          </span>
                        )}
                        <select
                          aria-label={`${t('assignment.status')}: ${item.title}`}
                          value={item.status}
                          onChange={(e) =>
                            void apiRequest(`/api/items/${item.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ status: e.target.value }),
                            }).then(() => loadDeadlines())
                          }
                          className="min-h-touch px-3 py-1.5 rounded-lg bg-app border border-border text-xs font-semibold text-primary"
                        >
                          <option value="todo">{t('assignment.status.todo')}</option>
                          <option value="in_progress">
                            {t('assignment.status.in_progress')}
                          </option>
                          <option value="submitted">
                            {t('assignment.status.submitted')}
                          </option>
                          <option value="graded">{t('assignment.status.graded')}</option>
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
