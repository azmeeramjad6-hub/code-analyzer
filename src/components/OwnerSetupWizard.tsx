import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Lock,
  Shield,
  ShieldCheck,
  Users,
} from 'lucide-react';

interface RemainingMemberDraft {
  name: string;
  password: string;
  confirmPassword: string;
}

interface OwnerSetupWizardProps {
  onSetupComplete: (ownerName: string, accountsCreated: number) => void;
}

const MIN_PASSWORD_LENGTH = 8;

const STEP_LABELS = [
  'Owner Password',
  'Owner Name',
  "Father's Name",
  'Father Password',
  "Brother's Name",
  'Brother Password',
  'Family Count',
  'Remaining Members',
  'Review & Confirm',
];

function PasswordField({
  id,
  label,
  value,
  onChange,
  placeholder,
  show,
  onToggleShow,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  show: boolean;
  onToggleShow: () => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-[#d1d5db]">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="new-password"
          spellCheck={false}
          placeholder={placeholder}
          className="w-full border border-[#4b1820] bg-[#050507] px-3.5 py-2.5 pr-11 font-mono text-xs text-white placeholder-[#6b7280] outline-none transition-colors focus:border-[#ff2e3d] focus:shadow-[0_0_0_1px_rgba(255,46,61,0.45)] sm:text-sm"
        />
        <button
          type="button"
          onClick={onToggleShow}
          aria-label={show ? 'Hide password' : 'Show password'}
          className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center text-[#9ca3af] hover:text-white"
        >
          {show ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}

export function OwnerSetupWizard({ onSetupComplete }: OwnerSetupWizardProps) {
  const [step, setStep] = useState(1);
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerConfirm, setOwnerConfirm] = useState('');
  const [ownerName, setOwnerName] = useState('Azmeer');

  const [fatherName, setFatherName] = useState('Amjad');
  const [fatherPassword, setFatherPassword] = useState('');
  const [fatherConfirm, setFatherConfirm] = useState('');

  const [brotherName, setBrotherName] = useState('Ateeb');
  const [brotherPassword, setBrotherPassword] = useState('');
  const [brotherConfirm, setBrotherConfirm] = useState('');

  const [totalFamilyCount, setTotalFamilyCount] = useState('6');
  const [additionalMembers, setAdditionalMembers] = useState<RemainingMemberDraft[]>([
    { name: '', password: '', confirmPassword: '' },
    { name: '', password: '', confirmPassword: '' },
    { name: '', password: '', confirmPassword: '' },
  ]);

  const [confirmed, setConfirmed] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const parsedCount = Number.parseInt(totalFamilyCount, 10);
  const validCount = Number.isInteger(parsedCount) && parsedCount >= 3 && parsedCount <= 20 ? parsedCount : 3;
  const remainingNeeded = Math.max(0, validCount - 3);
  const totalSteps = remainingNeeded > 0 ? 9 : 8;

  const syncAdditionalSlots = (count: number) => {
    const needed = Math.max(0, count - 3);
    setAdditionalMembers((prev) => {
      if (prev.length === needed) return prev;
      if (prev.length > needed) return prev.slice(0, needed);
      return [
        ...prev,
        ...Array.from({ length: needed - prev.length }, () => ({
          name: '',
          password: '',
          confirmPassword: '',
        })),
      ];
    });
  };

  const validateCurrentStep = (): string | null => {
    if (step === 1) {
      if (ownerPassword.length < MIN_PASSWORD_LENGTH) {
        return `Owner password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
      }
      if (ownerPassword !== ownerConfirm) {
        return 'Owner password confirmation does not match.';
      }
    } else if (step === 2) {
      if (!ownerName.trim()) return 'Owner account name is required.';
    } else if (step === 3) {
      if (!fatherName.trim()) return "Father's account name is required.";
      if (fatherName.trim().toLowerCase() === ownerName.trim().toLowerCase()) {
        return 'Each account must have a unique name.';
      }
    } else if (step === 4) {
      if (fatherPassword.length < MIN_PASSWORD_LENGTH) {
        return `Father account password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
      }
      if (fatherPassword !== fatherConfirm) {
        return 'Father account password confirmation does not match.';
      }
    } else if (step === 5) {
      const lower = brotherName.trim().toLowerCase();
      if (!lower) return "Brother's account name is required.";
      if (lower === ownerName.trim().toLowerCase() || lower === fatherName.trim().toLowerCase()) {
        return 'Each account must have a unique name.';
      }
    } else if (step === 6) {
      if (brotherPassword.length < MIN_PASSWORD_LENGTH) {
        return `Brother account password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
      }
      if (brotherPassword !== brotherConfirm) {
        return 'Brother account password confirmation does not match.';
      }
    } else if (step === 7) {
      if (!Number.isInteger(parsedCount) || parsedCount < 3 || parsedCount > 20) {
        return 'Total family members must be a whole number between 3 and 20.';
      }
    } else if (step === 8 && remainingNeeded > 0) {
      const used = new Set([
        ownerName.trim().toLowerCase(),
        fatherName.trim().toLowerCase(),
        brotherName.trim().toLowerCase(),
      ]);
      for (let i = 0; i < additionalMembers.length; i += 1) {
        const m = additionalMembers[i];
        const lower = m.name.trim().toLowerCase();
        if (!lower) return `Enter a name for family member #${i + 4}.`;
        if (used.has(lower)) return `Duplicate account name "${m.name.trim()}" is not allowed.`;
        used.add(lower);
        if (m.password.length < MIN_PASSWORD_LENGTH) {
          return `Password for "${m.name.trim()}" must be at least ${MIN_PASSWORD_LENGTH} characters.`;
        }
        if (m.password !== m.confirmPassword) {
          return `Password confirmation for "${m.name.trim()}" does not match.`;
        }
      }
    }
    return null;
  };

  const handleNext = () => {
    const err = validateCurrentStep();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg(null);
    setShowPasswords(false);
    if (step === 7) {
      syncAdditionalSlots(validCount);
      if (validCount === 3) {
        setStep(9);
        return;
      }
    }
    setStep((prev) => Math.min(9, prev + 1));
  };

  const handleBack = () => {
    setErrorMsg(null);
    setShowPasswords(false);
    if (step === 9 && remainingNeeded === 0) {
      setStep(7);
      return;
    }
    setStep((prev) => Math.max(1, prev - 1));
  };

  const handleSubmitSetup = async () => {
    if (!confirmed) {
      setErrorMsg('Please confirm the account list before completing setup.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/auth/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          ownerName: ownerName.trim(),
          ownerPassword,
          fatherName: fatherName.trim(),
          fatherPassword,
          brotherName: brotherName.trim(),
          brotherPassword,
          totalFamilyMembers: validCount,
          additionalMembers: additionalMembers.slice(0, remainingNeeded).map((m) => ({
            name: m.name.trim(),
            password: m.password,
          })),
          confirmed: true,
        }),
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || 'Setup could not be completed. Please review your entries.');
        return;
      }

      // Immediately wipe all plaintext passwords from component state.
      setOwnerPassword('');
      setOwnerConfirm('');
      setFatherPassword('');
      setFatherConfirm('');
      setBrotherPassword('');
      setBrotherConfirm('');
      setAdditionalMembers([]);

      onSetupComplete(data.ownerName || ownerName.trim(), Number(data.accountsCreated) || validCount);
    } catch {
      setErrorMsg('Unable to reach the server to complete setup. Please retry.');
    } finally {
      setSubmitting(false);
    }
  };

  const displayStepNumber = step === 9 && remainingNeeded === 0 ? 8 : step;
  const percentComplete = Math.round(((displayStepNumber - 1) / totalSteps) * 100);

  const reviewAccounts = [
    { name: ownerName.trim(), role: 'Owner (Primary Admin)' },
    { name: fatherName.trim(), role: 'Family · Father' },
    { name: brotherName.trim(), role: 'Family · Brother' },
    ...additionalMembers.slice(0, remainingNeeded).map((m) => ({
      name: m.name.trim(),
      role: 'Family Member',
    })),
  ];

  return (
    <div className="relative flex min-h-dvh w-full items-center justify-center overflow-y-auto bg-[#040406] px-4 py-8 text-[#f3f4f6]">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 20%, rgba(225,29,46,0.18), transparent 46%), linear-gradient(rgba(225,29,46,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(225,29,46,0.04) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 42px 42px, 42px 42px',
        }}
      />

      <div className="relative z-10 w-full max-w-[540px]">
        <div
          className="relative border border-[#6e151d] bg-[#09090d]/95 p-6 shadow-[0_24px_80px_rgba(0,0,0,0.85)] sm:p-8"
          style={{
            clipPath:
              'polygon(18px 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%, 0 18px)',
          }}
        >
          <div aria-hidden="true" className="absolute left-0 top-0 h-[2px] w-24 bg-[#ff2e3d]" />
          <div aria-hidden="true" className="absolute bottom-0 right-0 h-[2px] w-24 bg-[#ff2e3d]" />

          {/* Header */}
          <div className="flex flex-col items-center text-center">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.24em] text-[#ff2e3d]">
              <Shield className="h-3.5 w-3.5" aria-hidden="true" />
              <span>FIRST-TIME OWNER SETUP</span>
            </div>
            <h1 className="mt-2 font-display text-2xl font-bold italic tracking-tight text-white sm:text-3xl">
              Code <span className="text-[#ff2e3d]">Analyzer</span>
            </h1>
            <p className="mt-1 text-xs text-[#9ca3af]">
              Configure private owner &amp; family accounts. All passwords are hashed with Argon2id on the server.
            </p>
          </div>

          {/* Clear separated progress indicator */}
          <div
            className="mt-6 space-y-2"
            aria-label={`Setup step ${displayStepNumber} of ${totalSteps}, ${percentComplete} percent complete`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium tracking-wider">
              <span className="text-[#d1d5db]">
                STEP {displayStepNumber} OF {totalSteps}{' '}
                <span className="text-[#6b7280]">—</span>{' '}
                <span className="text-[#9ca3af]">{STEP_LABELS[step - 1]}</span>
              </span>
              <span className="border border-[#4a1218] bg-[#140709] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#fca5a5] tabular-nums">
                {percentComplete}% Complete
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden bg-[#18181f]">
              <div
                className="h-full bg-[#e11d2e] transition-all duration-300"
                style={{ width: `${Math.max(4, percentComplete)}%` }}
              />
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-2.5 border border-[#b91c1c] bg-[#2a070b] px-3.5 py-3 text-xs font-medium text-[#fecaca]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Step Content */}
          <div className="mt-6 space-y-4">
            {step === 1 && (
              <>
                <div className="text-sm font-semibold text-white">1. Create the owner private password</div>
                <p className="text-xs text-[#9ca3af]">
                  This password protects the primary administrator account and Step 5 of owner verification.
                </p>
                <PasswordField
                  id="setup-owner-pw"
                  label={`Owner Private Password (min ${MIN_PASSWORD_LENGTH} characters)`}
                  value={ownerPassword}
                  onChange={setOwnerPassword}
                  placeholder="Enter private password"
                  show={showPasswords}
                  onToggleShow={() => setShowPasswords((p) => !p)}
                />
                <PasswordField
                  id="setup-owner-pw-confirm"
                  label="Confirm Owner Password"
                  value={ownerConfirm}
                  onChange={setOwnerConfirm}
                  placeholder="Re-enter owner password"
                  show={showPasswords}
                  onToggleShow={() => setShowPasswords((p) => !p)}
                />
              </>
            )}

            {step === 2 && (
              <>
                <div className="text-sm font-semibold text-white">2. Owner account name</div>
                <p className="text-xs text-[#9ca3af]">
                  Primary administrator account with full family management permissions.
                </p>
                <div>
                  <label htmlFor="setup-owner-name" className="mb-1.5 block text-xs font-medium text-[#d1d5db]">
                    Owner Name
                  </label>
                  <input
                    id="setup-owner-name"
                    type="text"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="Azmeer"
                    className="w-full border border-[#4b1820] bg-[#050507] px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff2e3d]"
                  />
                </div>
              </>
            )}

            {step === 3 && (
              <>
                <div className="text-sm font-semibold text-white">3. Father&apos;s name</div>
                <p className="text-xs text-[#9ca3af]">
                  Used to register the father family account and Step 3 of owner verification.
                </p>
                <div>
                  <label htmlFor="setup-father-name" className="mb-1.5 block text-xs font-medium text-[#d1d5db]">
                    Father&apos;s Account Name
                  </label>
                  <input
                    id="setup-father-name"
                    type="text"
                    value={fatherName}
                    onChange={(e) => setFatherName(e.target.value)}
                    placeholder="Amjad"
                    className="w-full border border-[#4b1820] bg-[#050507] px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff2e3d]"
                  />
                </div>
              </>
            )}

            {step === 4 && (
              <>
                <div className="text-sm font-semibold text-white">
                  4. Create a private password for {fatherName.trim() || 'Father'}
                </div>
                <p className="text-xs text-[#9ca3af]">
                  Family accounts can access Code Analyzer but cannot manage owner security or other accounts.
                </p>
                <PasswordField
                  id="setup-father-pw"
                  label={`Private Password for ${fatherName.trim() || 'Father'}`}
                  value={fatherPassword}
                  onChange={setFatherPassword}
                  placeholder="Create a private password"
                  show={showPasswords}
                  onToggleShow={() => setShowPasswords((p) => !p)}
                />
                <PasswordField
                  id="setup-father-pw-confirm"
                  label="Confirm Password"
                  value={fatherConfirm}
                  onChange={setFatherConfirm}
                  placeholder="Re-enter password"
                  show={showPasswords}
                  onToggleShow={() => setShowPasswords((p) => !p)}
                />
              </>
            )}

            {step === 5 && (
              <>
                <div className="text-sm font-semibold text-white">5. Brother&apos;s name</div>
                <p className="text-xs text-[#9ca3af]">
                  Used to register the brother family account and Step 4 of owner verification.
                </p>
                <div>
                  <label htmlFor="setup-brother-name" className="mb-1.5 block text-xs font-medium text-[#d1d5db]">
                    Brother&apos;s Account Name
                  </label>
                  <input
                    id="setup-brother-name"
                    type="text"
                    value={brotherName}
                    onChange={(e) => setBrotherName(e.target.value)}
                    placeholder="Ateeb"
                    className="w-full border border-[#4b1820] bg-[#050507] px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff2e3d]"
                  />
                </div>
              </>
            )}

            {step === 6 && (
              <>
                <div className="text-sm font-semibold text-white">
                  6. Create a private password for {brotherName.trim() || 'Brother'}
                </div>
                <PasswordField
                  id="setup-brother-pw"
                  label={`Private Password for ${brotherName.trim() || 'Brother'}`}
                  value={brotherPassword}
                  onChange={setBrotherPassword}
                  placeholder="Create a private password"
                  show={showPasswords}
                  onToggleShow={() => setShowPasswords((p) => !p)}
                />
                <PasswordField
                  id="setup-brother-pw-confirm"
                  label="Confirm Password"
                  value={brotherConfirm}
                  onChange={setBrotherConfirm}
                  placeholder="Re-enter password"
                  show={showPasswords}
                  onToggleShow={() => setShowPasswords((p) => !p)}
                />
              </>
            )}

            {step === 7 && (
              <>
                <div className="text-sm font-semibold text-white">7. Total number of family members</div>
                <p className="text-xs text-[#9ca3af]">
                  Includes {ownerName.trim() || 'Owner'}, {fatherName.trim() || 'Father'}, and{' '}
                  {brotherName.trim() || 'Brother'}. Used for Step 2 of owner verification.
                </p>
                <div>
                  <label htmlFor="setup-family-count" className="mb-1.5 block text-xs font-medium text-[#d1d5db]">
                    Total Family Members (3–20)
                  </label>
                  <input
                    id="setup-family-count"
                    type="number"
                    min={3}
                    max={20}
                    value={totalFamilyCount}
                    onChange={(e) => setTotalFamilyCount(e.target.value)}
                    className="w-36 border border-[#4b1820] bg-[#050507] px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-[#ff2e3d] tabular-nums"
                  />
                </div>
                <p className="border border-[#2b1215] bg-[#0d090b] px-3 py-2 text-xs text-[#d1d5db]">
                  Remaining accounts to register next:{' '}
                  <span className="font-mono font-bold text-[#ff2e3d] tabular-nums">{remainingNeeded}</span>
                </p>
              </>
            )}

            {step === 8 && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-white">
                    8. Register remaining {remainingNeeded} family member{remainingNeeded === 1 ? '' : 's'}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPasswords((p) => !p)}
                    className="text-[11px] font-medium text-[#fca5a5] hover:text-white"
                  >
                    {showPasswords ? 'Hide Passwords' : 'Show Passwords'}
                  </button>
                </div>
                <div className="max-h-[340px] space-y-4 overflow-y-auto pr-1">
                  {additionalMembers.slice(0, remainingNeeded).map((member, idx) => (
                    <div key={idx} className="space-y-2.5 border border-[#2d1216] bg-[#060609] p-3.5">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#fca5a5]">
                        <Users className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Family Member #{idx + 4}</span>
                      </div>
                      <input
                        type="text"
                        aria-label={`Family member ${idx + 4} name`}
                        placeholder="Account name"
                        value={member.name}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAdditionalMembers((prev) =>
                            prev.map((m, i) => (i === idx ? { ...m, name: val } : m))
                          );
                        }}
                        className="w-full border border-[#4b1820] bg-[#050507] px-3 py-2 text-xs text-white placeholder-[#6b7280] outline-none focus:border-[#ff2e3d]"
                      />
                      <div className="grid gap-2 sm:grid-cols-2">
                        <input
                          type={showPasswords ? 'text' : 'password'}
                          aria-label={`Family member ${idx + 4} password`}
                          autoComplete="new-password"
                          placeholder={`Password (min ${MIN_PASSWORD_LENGTH})`}
                          value={member.password}
                          onChange={(e) => {
                            const val = e.target.value;
                            setAdditionalMembers((prev) =>
                              prev.map((m, i) => (i === idx ? { ...m, password: val } : m))
                            );
                          }}
                          className="w-full border border-[#4b1820] bg-[#050507] px-3 py-2 font-mono text-xs text-white placeholder-[#6b7280] outline-none focus:border-[#ff2e3d]"
                        />
                        <input
                          type={showPasswords ? 'text' : 'password'}
                          aria-label={`Family member ${idx + 4} confirm password`}
                          autoComplete="new-password"
                          placeholder="Confirm password"
                          value={member.confirmPassword}
                          onChange={(e) => {
                            const val = e.target.value;
                            setAdditionalMembers((prev) =>
                              prev.map((m, i) => (i === idx ? { ...m, confirmPassword: val } : m))
                            );
                          }}
                          className="w-full border border-[#4b1820] bg-[#050507] px-3 py-2 font-mono text-xs text-white placeholder-[#6b7280] outline-none focus:border-[#ff2e3d]"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}

            {step === 9 && (
              <>
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <ShieldCheck className="h-4 w-4 text-[#22c55e]" aria-hidden="true" />
                  <span>Review &amp; Confirm Accounts</span>
                </div>
                <p className="text-xs text-[#9ca3af]">
                  Verify all account names below. Submitted passwords are kept hidden and stored only as Argon2id hashes.
                </p>

                <div className="divide-y divide-[#251216] border border-[#3a1216] bg-[#060609]">
                  {reviewAccounts.map((acc, i) => (
                    <div key={`${acc.name}-${i}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                      <span className="font-semibold text-white">{acc.name}</span>
                      <span className="text-[11px] text-[#9ca3af]">{acc.role}</span>
                    </div>
                  ))}
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 border border-[#3a1216] bg-[#120709] px-3.5 py-3 text-xs text-[#e5e7eb]">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#e11d2e]"
                  />
                  <span>
                    I confirm these {reviewAccounts.length} accounts are correct and understand this one-time setup locks immediately once saved.
                  </span>
                </label>
              </>
            )}
          </div>

          {/* Navigation Controls */}
          <div className="mt-6 flex items-center justify-between gap-3 border-t border-[#251216] pt-4">
            <button
              type="button"
              disabled={step === 1 || submitting}
              onClick={handleBack}
              className="cyber-btn-sm inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#d1d5db] disabled:opacity-40"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back
            </button>

            {step < 9 ? (
              <button
                type="button"
                onClick={handleNext}
                className="cyber-btn inline-flex items-center gap-1.5 px-5 py-2 font-display text-xs font-bold tracking-[0.12em] text-white uppercase"
              >
                <span>Continue</span>
                <ArrowRight className="h-3.5 w-3.5 text-[#ff2e3d]" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting || !confirmed}
                onClick={() => void handleSubmitSetup()}
                className="cyber-btn inline-flex items-center gap-2 px-5 py-2 font-display text-xs font-bold tracking-[0.12em] text-white uppercase disabled:opacity-50"
              >
                {submitting ? (
                  <Lock className="h-3.5 w-3.5 animate-pulse text-[#ff2e3d]" aria-hidden="true" />
                ) : (
                  <Check className="h-3.5 w-3.5 text-[#22c55e]" aria-hidden="true" />
                )}
                <span>{submitting ? 'Saving Securely...' : 'Complete Setup'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
