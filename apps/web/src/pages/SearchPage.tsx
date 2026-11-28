import React, { useCallback, useEffect, useState } from 'react';
import DOMPurify from 'dompurify';
import type { Course, SearchResult } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.js';
import { Icon } from '../components/ui/Icons.js';

export default function SearchPage() {
  const { t } = useI18n();
  const { search, navigate } = useRouter();
  const initialQ = new URLSearchParams(search).get('q') || '';

  const [query, setQuery] = useState(initialQ);
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseFilter, setCourseFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [fromWeek, setFromWeek] = useState('');
  const [toWeek, setToWeek] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    void apiRequest<{ courses: Course[] }>('/api/courses?includeArchived=true').then(
      (res) => setCourses(res.courses)
    );
  }, []);

  const runSearch = useCallback(
    async (qVal: string) => {
      if (!qVal.trim()) {
        setResults([]);
        return;
      }
      setLoading(true);
      try {
        const qs = new URLSearchParams({ q: qVal.trim() });
        if (courseFilter) qs.set('course', courseFilter);
        if (typeFilter) qs.set('type', typeFilter);
        if (fromWeek !== '') qs.set('fromMeeting', fromWeek);
        if (toWeek !== '') qs.set('toMeeting', toWeek);
        if (tagFilter.trim()) qs.set('tag', tagFilter.trim());

        const res = await apiRequest<{ results: SearchResult[] }>(
          `/api/search?${qs.toString()}`
        );
        setResults(res.results);
      } finally {
        setLoading(false);
      }
    },
    [courseFilter, typeFilter, fromWeek, toWeek, tagFilter]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runSearch(query);
      const nextUrl = query.trim()
        ? `/search?q=${encodeURIComponent(query.trim())}`
        : '/search';
      if (window.location.pathname + window.location.search !== nextUrl) {
        navigate(nextUrl, { replace: true });
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query, runSearch, navigate]);

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-primary">{t('search.title')}</h1>
      </div>

      {/* Search Box */}
      <div className="relative">
        <Icon
          name="search"
          className="w-5 h-5 text-muted absolute left-4 top-1/2 -translate-y-1/2"
        />
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('search.placeholder')}
          aria-label={t('search.title')}
          className="w-full min-h-[48px] pl-11 pr-4 py-3 rounded-2xl bg-surface border border-border-strong text-primary text-base shadow-sm"
        />
      </div>

      {/* Filters (FR-SRC-03) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 bg-surface border border-border rounded-xl p-3">
        <select
          aria-label={t('search.filterCourse')}
          value={courseFilter}
          onChange={(e) => setCourseFilter(e.target.value)}
          className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-app border border-border text-xs text-primary"
        >
          <option value="">{t('deadlines.allCourses')}</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          aria-label={t('search.filterType')}
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-app border border-border text-xs text-primary"
        >
          <option value="">{t('search.filterType')}</option>
          <option value="material">{t('item.type.material')}</option>
          <option value="assignment">{t('item.type.assignment')}</option>
          <option value="note">{t('item.type.note')}</option>
          <option value="other">{t('item.type.other')}</option>
        </select>

        <input
          type="number"
          min={0}
          max={40}
          placeholder={t('search.filterFromWeek')}
          aria-label={t('search.filterFromWeek')}
          value={fromWeek}
          onChange={(e) => setFromWeek(e.target.value)}
          className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-app border border-border text-xs text-primary"
        />

        <input
          type="number"
          min={0}
          max={40}
          placeholder={t('search.filterToWeek')}
          aria-label={t('search.filterToWeek')}
          value={toWeek}
          onChange={(e) => setToWeek(e.target.value)}
          className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-app border border-border text-xs text-primary"
        />

        <input
          type="text"
          placeholder={t('search.filterTag')}
          aria-label={t('search.filterTag')}
          value={tagFilter}
          onChange={(e) => setTagFilter(e.target.value)}
          className="col-span-2 sm:col-span-1 min-h-[40px] px-2.5 py-1.5 rounded-lg bg-app border border-border text-xs text-primary"
        />
      </div>

      {/* Results List */}
      {loading ? (
        <div className="p-8 text-center text-sm text-secondary">{t('common.loading')}</div>
      ) : query.trim() && results.length === 0 ? (
        <div className="rounded-2xl bg-surface border border-border p-10 text-center text-sm text-secondary">
          {t('search.noResults')}
        </div>
      ) : (
        <div className="space-y-3">
          {results.map((r) => (
            <Link
              key={`${r.chunkId}-${r.pageNo}`}
              to={`/items/${r.itemId}?page=${r.pageNo}`}
              className="block rounded-xl bg-surface border border-border hover:border-accent p-4 space-y-1.5 transition-colors"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-secondary">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: r.courseColor }}
                    aria-hidden="true"
                  />
                  <span>{r.courseName}</span>
                  <span>·</span>
                  <span>
                    {r.meetingNumber === 0
                      ? t('meeting.general')
                      : t('meeting.week', { n: r.meetingNumber })}
                  </span>
                </span>

                <span className="px-2 py-0.5 rounded bg-subtle text-primary font-semibold">
                  {t(`item.type.${r.itemType}`)} · Page/Slide {r.pageNo}
                </span>
              </div>

              <h2 className="font-bold text-base text-primary">{r.itemTitle}</h2>

              <p
                className="text-sm text-secondary leading-relaxed"
                dangerouslySetInnerHTML={{
                  __html: DOMPurify.sanitize(r.snippetHtml, {
                    ALLOWED_TAGS: ['mark'],
                    ALLOWED_ATTR: [],
                  }),
                }}
              />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
