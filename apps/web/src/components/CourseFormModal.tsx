import React, { useEffect, useState } from 'react';
import { COURSE_COLORS, type Course } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest, ApiClientError } from '../lib/api.js';
import { Modal } from './ui/Modal.js';
import { useToast } from './ui/Toast.js';

export function CourseFormModal({
  open,
  onClose,
  initialCourse,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  initialCourse?: Course | null;
  onSaved: (course: Course) => void;
}) {
  const { t } = useI18n();
  const { pushToast } = useToast();

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [lecturer, setLecturer] = useState('');
  const [semester, setSemester] = useState('2026 Ganjil');
  const [color, setColor] = useState<string>(COURSE_COLORS[0].hex);
  const [meetingCount, setMeetingCount] = useState(16);
  const [startDate, setStartDate] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (initialCourse) {
      setName(initialCourse.name);
      setCode(initialCourse.code);
      setLecturer(initialCourse.lecturer);
      setSemester(initialCourse.semester);
      setColor(initialCourse.color);
      setMeetingCount(initialCourse.meetingCount);
      setStartDate(initialCourse.startDate || '');
    } else {
      setName('');
      setCode('');
      setLecturer('');
      setSemester('2026 Ganjil');
      setColor(COURSE_COLORS[0].hex);
      setMeetingCount(16);
      setStartDate('');
    }
  }, [initialCourse, open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name,
        code,
        lecturer,
        semester,
        color,
        meetingCount: Number(meetingCount) || 16,
        startDate: startDate || null,
      };
      if (initialCourse) {
        const res = await apiRequest<{ course: Course }>(
          `/api/courses/${initialCourse.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify(payload),
          }
        );
        onSaved(res.course);
      } else {
        const res = await apiRequest<{ course: Course }>('/api/courses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onSaved(res.course);
      }
      onClose();
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Failed to save course',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initialCourse ? t('course.edit') : t('course.create')}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="crs-name" className="block text-sm font-medium text-primary mb-1">
            {t('course.name')} *
          </label>
          <input
            id="crs-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Database Systems"
            className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="crs-code" className="block text-sm font-medium text-primary mb-1">
              {t('course.code')}
            </label>
            <input
              id="crs-code"
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="IF2210"
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            />
          </div>
          <div>
            <label htmlFor="crs-semester" className="block text-sm font-medium text-primary mb-1">
              {t('course.semester')}
            </label>
            <input
              id="crs-semester"
              type="text"
              value={semester}
              onChange={(e) => setSemester(e.target.value)}
              placeholder="2026 Ganjil"
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            />
          </div>
        </div>

        <div>
          <label htmlFor="crs-lecturer" className="block text-sm font-medium text-primary mb-1">
            {t('course.lecturer')}
          </label>
          <input
            id="crs-lecturer"
            type="text"
            value={lecturer}
            onChange={(e) => setLecturer(e.target.value)}
            placeholder="Dr. Sari Wijaya"
            className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="crs-meetings" className="block text-sm font-medium text-primary mb-1">
              {t('course.meetingCount')}
            </label>
            <input
              id="crs-meetings"
              type="number"
              min={1}
              max={40}
              value={meetingCount}
              onChange={(e) => setMeetingCount(Number.parseInt(e.target.value || '16', 10))}
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            />
          </div>
          <div>
            <label htmlFor="crs-start" className="block text-sm font-medium text-primary mb-1">
              {t('course.startDate')}
            </label>
            <input
              id="crs-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            />
          </div>
        </div>

        <div>
          <span className="block text-sm font-medium text-primary mb-2">
            {t('course.color')}
          </span>
          <div className="flex flex-wrap gap-2">
            {COURSE_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-label={c.label}
                aria-pressed={color === c.hex}
                onClick={() => setColor(c.hex)}
                className={`w-9 h-9 rounded-full flex items-center justify-center border-2 ${
                  color === c.hex ? 'border-primary scale-110' : 'border-transparent'
                }`}
                style={{ backgroundColor: c.hex }}
              >
                {color === c.hex && <span className="w-2.5 h-2.5 rounded-full bg-white" />}
              </button>
            ))}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="min-h-touch px-4 py-2 rounded-lg border border-border text-sm font-medium"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="min-h-touch px-4 py-2 rounded-lg bg-accent text-accent-fg text-sm font-semibold hover:bg-accent-hover disabled:opacity-60"
          >
            {saving
              ? t('common.loading')
              : initialCourse
                ? t('course.save')
                : t('course.create')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
