import React, { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { useRouter } from '../lib/router.js';

export interface CourseItemRef {
  id: string;
  title: string;
  filename: string | null;
}

/**
 * Replaces [[target#slide-5]] or [[target#page-5]] or [[target]] with safe internal anchor tags (FR-NOTE-04).
 */
function preprocessSlideLinks(
  md: string,
  courseItems: CourseItemRef[]
): string {
  return md.replace(/\[\[([^\]]+)\]\]/g, (_full, inner: string) => {
    const [rawTarget, rawAnchor] = inner.split('#');
    const targetName = rawTarget.trim().toLowerCase();
    const pageMatch = /(?:slide|page|p|s)?[-_\s]*(\d+)/i.exec(rawAnchor || '');
    const pageNo = pageMatch ? Number.parseInt(pageMatch[1], 10) : 1;

    const matched = courseItems.find(
      (ci) =>
        ci.id.toLowerCase() === targetName ||
        ci.title.toLowerCase() === targetName ||
        (ci.filename && ci.filename.toLowerCase() === targetName) ||
        (ci.filename && ci.filename.toLowerCase().includes(targetName)) ||
        ci.title.toLowerCase().includes(targetName)
    );

    if (matched) {
      const label = rawAnchor ? `${rawTarget.trim()} (${rawAnchor.trim()})` : rawTarget.trim();
      return `[${label}](/items/${matched.id}?page=${pageNo})`;
    }
    return `\`[[${inner}]]\``;
  });
}

export default function MarkdownView({
  markdown,
  courseItems = [],
  className = '',
}: {
  markdown: string;
  courseItems?: CourseItemRef[];
  className?: string;
}) {
  const { navigate } = useRouter();

  const sanitizedHtml = useMemo(() => {
    const withLinks = preprocessSlideLinks(markdown || '', courseItems);
    const rawHtml = marked.parse(withLinks, { async: false, gfm: true, breaks: true }) as string;
    return DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true },
      ALLOWED_ATTR: ['href', 'title', 'target', 'rel', 'class', 'checked', 'disabled', 'type'],
    });
  }, [markdown, courseItems]);

  return (
    <div
      className={`prose-study text-primary break-words ${className}`}
      onClick={(e) => {
        const anchor = (e.target as HTMLElement).closest('a');
        if (!anchor) return;
        const href = anchor.getAttribute('href') || '';
        if (href.startsWith('/items/') || href.startsWith('/courses/')) {
          e.preventDefault();
          navigate(href);
        }
      }}
      dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
    />
  );
}
