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

const TRANSCRIPTION_FAILED_MESSAGE =
  'Could not transcribe the recording. Please try again or type your message.';

const AUDIO_EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
};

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

  // The provider rejects type parameters (`audio/webm;codecs=opus`), so send the base type only.
  const baseType = params.file.type.split(';')[0].trim().toLowerCase();
  const extension = AUDIO_EXTENSIONS[baseType];
  const upload = extension
    ? new File([params.file], `audio.${extension}`, { type: baseType })
    : params.file;

  const form = new FormData();
  form.append('file', upload, upload.name || 'audio.webm');
  form.append('model', 'saaras:v4');
  form.append('mode', params.mode ?? 'codemix');
  form.append('language_code', params.languageCode ?? 'unknown');

  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  let res: Response;
  try {
    res = await fetchFn('https://api.sarvam.ai/speech-to-text', {
      method: 'POST',
      headers: {
        'api-subscription-key': apiKey,
      },
      body: form,
    });
  } catch (err) {
    console.error('Sarvam speech-to-text request failed:', err instanceof Error ? err.message : err);
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, TRANSCRIPTION_FAILED_MESSAGE, undefined, 502);
  }

  if (!res.ok) {
    // Provider details stay in the server log; the audio and any transcript are never logged.
    const errText = await res.text().catch(() => '');
    console.error(
      `Sarvam speech-to-text failed (${res.status}, sent as ${upload.type || 'unknown type'}): ${(errText || res.statusText).slice(0, 500)}`,
    );
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      TRANSCRIPTION_FAILED_MESSAGE,
      undefined,
      res.status >= 400 && res.status < 500 ? 400 : 502,
    );
  }

  // A 200 whose body is not the expected JSON object is a provider failure like any other.
  const json = (await res.json().catch(() => null)) as {
    transcript?: string;
    language_code?: string | null;
  } | null;
  if (json === null || typeof json !== 'object') {
    console.error(`Sarvam speech-to-text answered ${res.status} with a body that is not a JSON object`);
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, TRANSCRIPTION_FAILED_MESSAGE, undefined, 502);
  }

  return {
    transcript: json.transcript ?? '',
    language_code: json.language_code ?? null,
  };
}
