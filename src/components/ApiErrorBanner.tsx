import React, { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, Clock, KeyRound, CreditCard } from 'lucide-react';
import type { ApiErrorDetails } from '../types/learning';

interface ApiErrorBannerProps {
  error: ApiErrorDetails;
  onRetry?: () => void;
  retryDisabled?: boolean;
  extraContent?: React.ReactNode;
}

export const ApiErrorBanner: React.FC<ApiErrorBannerProps> = ({
  error,
  onRetry,
  retryDisabled = false,
  extraContent,
}) => {
  const [countdown, setCountdown] = useState<number>(
    error.retryable && error.retryAfterSeconds ? Math.min(error.retryAfterSeconds, 60) : 0
  );

  useEffect(() => {
    setCountdown(
      error.retryable && error.retryAfterSeconds ? Math.min(error.retryAfterSeconds, 60) : 0
    );
  }, [error]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setInterval(() => {
      setCountdown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  const titleByCode: Record<string, string> = {
    MISSING_API_KEY: 'Gemini API Key Missing (HTTP 401)',
    INVALID_API_KEY: 'API Authentication Failed (HTTP 401)',
    PERMISSION_DENIED: 'API Access or Permission Denied (HTTP 403)',
    BILLING_REQUIRED: 'Billing or Tier Restriction (HTTP 403)',
    INVALID_REQUEST: 'Invalid Request (HTTP 400)',
    INVALID_YOUTUBE_URL: 'Invalid YouTube URL (HTTP 400)',
    UNSUPPORTED_VIDEO_SOURCE: 'Unsupported Video Source (HTTP 400)',
    UNSUPPORTED_FILE_FORMAT: 'Unsupported Uploaded File Format (HTTP 400)',
    MISSING_VIDEO_ACCESS: 'Video Access Unavailable',
    MISSING_TRANSCRIPT: 'Transcript or Speech Unavailable',
    TTS_GENERATION_ERROR: 'AI Voice Generation Failed',
    UNSUPPORTED_LANGUAGE: 'Unsupported Language Selection',
    AUDIO_SYNC_ERROR: 'Audio Synchronization Error',
    RATE_LIMIT_429: 'Gemini Quota / Rate Limit Exceeded (HTTP 429)',
    MODEL_QUOTA: 'Model Quota Exceeded (HTTP 429)',
    QUOTA_EXHAUSTED: 'Daily Gemini Quota Exhausted (HTTP 429)',
    MODEL_UNAVAILABLE: 'Model or Endpoint Not Found (HTTP 404)',
    UPSTREAM_UNAVAILABLE: 'Server Temporarily Unavailable (HTTP 500/503)',
    TIMEOUT: 'Request Timed Out',
    CANCELLED: 'Request Cancelled',
  };

  const heading = (error.code && titleByCode[error.code]) || 'Request Could Not Complete';
  const Icon =
    error.code === 'INVALID_API_KEY' || error.code === 'MISSING_API_KEY'
      ? KeyRound
      : error.code === 'BILLING_REQUIRED'
        ? CreditCard
        : error.isQuotaError
          ? Clock
          : AlertCircle;

  return (
    <div
      role="alert"
      className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/30 p-4 space-y-2.5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Icon className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <p className="font-semibold text-red-900 dark:text-red-200">
              {heading}
              {error.model ? ` · ${error.model}` : ''}
            </p>
            <p className="text-red-800 dark:text-red-200/90 leading-relaxed">{error.message}</p>
            {error.suggestion && (
              <p className="text-red-700/90 dark:text-red-300/80 leading-relaxed">
                {error.suggestion}
              </p>
            )}
          </div>
        </div>

        {onRetry && (
          <button
            type="button"
            disabled={retryDisabled || countdown > 0}
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-300 dark:border-red-800 bg-white dark:bg-slate-900 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 tabular-nums"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {countdown > 0 ? `Retry in ${countdown}s` : 'Retry'}
          </button>
        )}
      </div>

      {extraContent && (
        <div className="pt-2 border-t border-red-200/70 dark:border-red-900/50 text-xs text-red-800 dark:text-red-200">
          {extraContent}
        </div>
      )}
    </div>
  );
};
