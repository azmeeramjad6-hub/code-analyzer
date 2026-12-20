import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Eye, EyeOff, Lock, Shield, ShieldAlert } from 'lucide-react';
import { setMemorySessionToken } from '../utils/authClient';

interface OwnerLoginGateProps {
  initialLocked?: boolean;
  initialRetrySeconds?: number;
  initialConfigured?: boolean;
  onAuthenticated: () => void;
}

interface ChallengeState {
  challengeId: string;
  step: number;
  totalSteps: number;
  prompt: string;
  inputType: 'text' | 'number' | 'password';
  placeholder: string;
}

const DEFAULT_TOTAL_STEPS = 5;
const DENIED_FALLBACK = 'ACCESS DENIED — Please enter all details correctly.';

export function OwnerLoginGate({
  initialLocked = false,
  initialRetrySeconds = 0,
  initialConfigured = true,
  onAuthenticated,
}: OwnerLoginGateProps) {
  const [challenge, setChallenge] = useState<ChallengeState | null>(null);
  const [answer, setAnswer] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lockSeconds, setLockSeconds] = useState(initialLocked ? initialRetrySeconds : 0);
  const [configured, setConfigured] = useState(initialConfigured);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const startFreshChallenge = useCallback(async (preserveError = false) => {
    setInitializing(true);
    setAnswer('');
    setShowPassword(false);
    if (!preserveError) setErrorMsg(null);
    try {
      const resp = await fetch('/api/auth/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        credentials: 'same-origin',
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 503) {
        setConfigured(false);
        setChallenge(null);
        setErrorMsg(data.error || 'Owner authentication is not configured on the server.');
        return;
      }
      if (resp.status === 429) {
        const retry = Number(data.retryAfterSeconds) || 60;
        if (data.locked) setLockSeconds(retry);
        setErrorMsg(data.message || `Too many failed attempts. Try again in ${retry}s.`);
        setChallenge(null);
        return;
      }
      if (!resp.ok || !data.challengeId) {
        setErrorMsg(data.message || DENIED_FALLBACK);
        setChallenge(null);
        return;
      }
      setConfigured(true);
      setChallenge({
        challengeId: data.challengeId,
        step: data.step,
        totalSteps: data.totalSteps || DEFAULT_TOTAL_STEPS,
        prompt: data.prompt,
        inputType: data.inputType || 'text',
        placeholder: data.placeholder || 'Enter answer',
      });
    } catch {
      setErrorMsg('Unable to reach verification server. Please retry.');
    } finally {
      setInitializing(false);
    }
  }, []);

  useEffect(() => {
    if (lockSeconds > 0) {
      setInitializing(false);
      return;
    }
    void startFreshChallenge(false);
  }, [startFreshChallenge]);

  // Countdown timer when temporarily locked out.
  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          void startFreshChallenge(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockSeconds, startFreshChallenge]);

  useEffect(() => {
    if (!initializing && lockSeconds <= 0 && challenge) {
      inputRef.current?.focus();
    }
  }, [initializing, lockSeconds, challenge?.step]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || initializing || lockSeconds > 0 || !challenge) return;
    if (answer.length === 0) {
      setErrorMsg(DENIED_FALLBACK);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    const submittedAnswer = answer;
    setAnswer('');

    try {
      const resp = await fetch('/api/auth/step', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          challengeId: challenge.challengeId,
          step: challenge.step,
          answer: submittedAnswer,
        }),
      });
      const data = await resp.json().catch(() => ({}));

      if (resp.status === 429) {
        const retry = Number(data.retryAfterSeconds) || 60;
        setLockSeconds(retry);
        setChallenge(null);
        setShowPassword(false);
        setErrorMsg(data.message || `${DENIED_FALLBACK} Too many failed attempts.`);
        return;
      }

      if (!resp.ok || data.denied || !data.ok) {
        setShowPassword(false);
        setErrorMsg(data.message || DENIED_FALLBACK);
        await startFreshChallenge(true);
        return;
      }

      if (data.authenticated) {
        if (typeof data.token === 'string' && data.token.length > 0) {
          setMemorySessionToken(data.token);
        }
        setShowPassword(false);
        setChallenge(null);
        onAuthenticated();
        return;
      }

      setShowPassword(false);
      setChallenge((prev) =>
        prev
          ? {
              ...prev,
              step: data.step,
              totalSteps: data.totalSteps || DEFAULT_TOTAL_STEPS,
              prompt: data.prompt,
              inputType: data.inputType || 'text',
              placeholder: data.placeholder || 'Enter answer',
            }
          : null
      );
    } catch {
      setErrorMsg('Verification request failed. Please try again.');
      await startFreshChallenge(true);
    } finally {
      setLoading(false);
    }
  };

  const currentStep = challenge?.step ?? 1;
  const totalSteps = challenge?.totalSteps ?? DEFAULT_TOTAL_STEPS;
  const isPasswordStep = currentStep === 5 || challenge?.inputType === 'password';
  const formatLock = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="relative flex min-h-dvh w-full items-center justify-center overflow-hidden bg-[#040406] px-4 py-8 text-[#f3f4f6]">
      {/* Subtle crimson cyber grid & radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 25%, rgba(225,29,46,0.18), transparent 46%), linear-gradient(rgba(225,29,46,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(225,29,46,0.04) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 42px 42px, 42px 42px',
        }}
      />

      <div className="relative z-10 w-full max-w-[460px]">
        {/* Outer security frame */}
        <div
          className="relative border border-[#6e151d] bg-[#09090d]/95 p-6 shadow-[0_24px_80px_rgba(0,0,0,0.85)] sm:p-8"
          style={{
            clipPath:
              'polygon(18px 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%, 0 18px)',
          }}
        >
          {/* Corner crimson accent bars */}
          <div aria-hidden="true" className="absolute left-0 top-0 h-[2px] w-24 bg-[#ff2e3d]" />
          <div aria-hidden="true" className="absolute bottom-0 right-0 h-[2px] w-24 bg-[#ff2e3d]" />

          {/* Identity Header */}
          <div className="flex flex-col items-center text-center">
            <div className="relative mb-4 h-20 w-20 overflow-hidden border border-[#e11d2e]/70 bg-[#050507] shadow-[0_0_24px_rgba(225,29,46,0.3)]">
              <img
                src="/assets/hacker-hood.png"
                alt="Code Analyzer security emblem"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover object-top"
              />
            </div>

            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.26em] text-[#ff2e3d]">
              <Shield className="h-3.5 w-3.5" aria-hidden="true" />
              <span>RESTRICTED ACCESS</span>
            </div>

            <h1 className="mt-2 font-display text-3xl font-bold italic tracking-tight text-white">
              Code <span className="text-[#ff2e3d]">Analyzer</span>
            </h1>
            <p className="mt-1 text-xs tracking-[0.2em] text-[#9ca3af]">
              OWNER-ONLY 5-STEP VERIFICATION
            </p>
          </div>

          {/* 5-Step Progress Indicator */}
          <div className="mt-6" aria-label={`Verification step ${currentStep} of ${totalSteps}`}>
            <div className="mb-2 flex items-center justify-between text-[11px] font-medium tracking-wider text-[#9ca3af]">
              <span>
                {lockSeconds > 0
                  ? 'ACCESS LOCKED'
                  : `STEP ${currentStep} OF ${totalSteps}`}
              </span>
              <span className="tabular-nums text-[#d1d5db]">
                {lockSeconds > 0 ? formatLock(lockSeconds) : `${Math.round(((currentStep - 1) / totalSteps) * 100)}%`}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {Array.from({ length: totalSteps }, (_, idx) => {
                const stepNum = idx + 1;
                const isComplete = lockSeconds <= 0 && stepNum < currentStep;
                const isActive = lockSeconds <= 0 && stepNum === currentStep;
                return (
                  <div
                    key={stepNum}
                    className={`flex h-7 items-center justify-center border text-[11px] font-bold tabular-nums transition-colors ${
                      isComplete
                        ? 'border-[#16a34a] bg-[#052e16]/80 text-[#4ade80]'
                        : isActive
                        ? 'border-[#ff2e3d] bg-[#3b0a10] text-white shadow-[0_0_12px_rgba(255,46,61,0.35)]'
                        : 'border-[#27272f] bg-[#0d0d12] text-[#6b7280]'
                    }`}
                    aria-current={isActive ? 'step' : undefined}
                  >
                    {isComplete ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : stepNum}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Alert / Access Denied Banner */}
          {errorMsg && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-2.5 border border-[#b91c1c] bg-[#2a070b] px-3.5 py-3 text-xs font-medium text-[#fecaca]"
            >
              {lockSeconds > 0 ? (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
              )}
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Lockout Panel */}
          {lockSeconds > 0 ? (
            <div className="mt-6 border border-[#7f1d1d] bg-[#160507] p-5 text-center">
              <Lock className="mx-auto h-7 w-7 text-[#ff2e3d]" aria-hidden="true" />
              <p className="mt-2 font-display text-sm font-semibold tracking-wider text-white">
                TEMPORARY SECURITY LOCKOUT
              </p>
              <p className="mt-1 text-xs text-[#fca5a5]">
                Too many failed verification attempts. Try again in{' '}
                <span className="font-mono font-bold text-white tabular-nums">
                  {formatLock(lockSeconds)}
                </span>
                .
              </p>
            </div>
          ) : !configured ? (
            <div className="mt-6 border border-[#7f1d1d] bg-[#160507] p-5 text-center text-xs text-[#fca5a5]">
              Server authentication hashes are missing. Configure OWNER_STEP1_HASH through
              OWNER_STEP5_HASH in the server environment before accessing the console.
            </div>
          ) : (
            <form onSubmit={handleSubmit} autoComplete="off" className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="owner-step-input"
                  className="block font-display text-base font-semibold tracking-wide text-white"
                >
                  {initializing
                    ? 'Initializing secure verification...'
                    : challenge?.prompt ?? 'Loading step...'}
                </label>

                <div className="relative mt-3">
                  <input
                    ref={inputRef}
                    id="owner-step-input"
                    name={`owner_verify_step_${currentStep}`}
                    type={isPasswordStep ? (showPassword ? 'text' : 'password') : 'text'}
                    inputMode={currentStep === 2 ? 'numeric' : 'text'}
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    disabled={loading || initializing || !challenge}
                    autoComplete="new-password"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={challenge?.placeholder ?? 'Enter answer'}
                    className={`w-full border border-[#4b1820] bg-[#050507] px-3.5 py-3 text-sm text-white placeholder-[#6b7280] outline-none transition-colors focus:border-[#ff2e3d] focus:shadow-[0_0_0_1px_rgba(255,46,61,0.45)] disabled:opacity-60 ${
                      isPasswordStep ? 'pr-11 font-mono' : ''
                    }`}
                  />

                  {isPasswordStep && (
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center text-[#9ca3af] transition-colors hover:text-white"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || initializing || !challenge}
                className="cyber-btn flex w-full items-center justify-center gap-2 py-3 font-display text-sm font-bold tracking-[0.14em] text-white uppercase disabled:opacity-55"
              >
                <Lock className="h-4 w-4 text-[#ff2e3d]" aria-hidden="true" />
                <span>
                  {loading
                    ? 'Verifying...'
                    : currentStep === totalSteps
                    ? 'Unlock Analyzer'
                    : 'Verify & Continue'}
                </span>
              </button>
            </form>
          )}

          {/* Minimal Footer */}
          <p className="mt-6 text-center text-[11px] text-[#6b7280]">
            Private console. All five verification steps are required on the server.
          </p>
        </div>
      </div>
    </div>
  );
}
