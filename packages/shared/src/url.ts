export interface NormalizedBaseUrl {
  url: string;
  hints: string[];
}

export function normalizeAiBaseUrl(rawInput: string): NormalizedBaseUrl {
  const hints: string[] = [];
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Base URL is required');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format. Include http:// or https://');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Base URL must use http:// or https://');
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');

  const endpointSuffixes = ['/chat/completions', '/completions', '/embeddings', '/models'];
  for (const suffix of endpointSuffixes) {
    if (pathname.toLowerCase().endsWith(suffix)) {
      pathname = pathname.slice(0, pathname.length - suffix.length).replace(/\/+$/, '');
      hints.push(
        `Removed "${suffix}" from Base URL — StudyShelf appends API endpoint paths automatically.`
      );
      break;
    }
  }

  if (!pathname || pathname === '') {
    pathname = '/v1';
    hints.push('Appended "/v1" to bare host URL.');
  }

  const normalized = `${parsed.protocol}//${parsed.host}${pathname}`;
  return { url: normalized, hints };
}
