import { AppError, ERROR_CODES } from '@twiggy/shared';

export interface TranscribeResult {
  transcript: string;
  language_code: string | null;
}

export type TranscribeAudioFn = (params: {
  file: File;
  mode?: 'transcribe' | 'codemix' | 'translate';
  languageCode?: string;
}) => Promise<TranscribeResult>;

const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // 5 MB (~30s webm/opus or wav safety cap)

export async function transcribeWithSarvam(params: {
  file: File;
  mode?: 'transcribe' | 'codemix' | 'translate';
  languageCode?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<TranscribeResult> {
  const apiKey = params.apiKey ?? process.env.SARVAM_API_KEY;
  if (!apiKey) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      'Voice transcription is not configured (missing SARVAM_API_KEY)',
      undefined,
      503,
    );
  }

  if (params.file.size === 0) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Audio file is empty');
  }
  if (params.file.size > MAX_AUDIO_BYTES) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      'Audio exceeds 30-second / 5 MB REST limit; please record a shorter clip',
    );
  }

  const form = new FormData();
  form.append('file', params.file, params.file.name || 'audio.webm');
  form.append('model', 'saaras:v4');
  form.append('mode', params.mode ?? 'codemix');
  form.append('language_code', params.languageCode ?? 'unknown');

  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const res = await fetchFn('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: {
      'api-subscription-key': apiKey,
    },
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Sarvam speech-to-text failed (${res.status}): ${errText || res.statusText}`,
      undefined,
      res.status >= 400 && res.status < 500 ? 400 : 502,
    );
  }

  const json = (await res.json()) as {
    transcript?: string;
    language_code?: string | null;
  };

  return {
    transcript: json.transcript ?? '',
    language_code: json.language_code ?? null,
  };
}
