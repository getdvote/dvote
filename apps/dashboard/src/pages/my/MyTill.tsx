import { useVendorApi } from '../../lib/vendor-workspace';
import { WorkspaceLink as Link } from '../../lib/vendor-workspace';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BarcodeScanIcon as BarcodeScan,
  CameraIcon as Camera,
  GiftIcon as Gift,
  LoaderIcon as Loader2,
  ScannerIcon as ScanLine,
} from '@solar-icons/react/linear';
import { useEffect, useRef, useState, type ComponentType, type FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { BrandIllustration, type IllustrationName } from '../../components/BrandArt';
import { ErrorAlert } from '../../components/ErrorAlert';
import { Field } from '../../components/Field';
import { Segmented } from '../../components/segmented';
import { num } from '../../components/PageHeader';
import { CameraBlockedHelp, useCameraGranted } from '../../components/camera-help';
import { QrScanner, type CameraProblem } from '../../components/QrScanner';
import { PairPhone } from './pair-phone';
import { errorText, t } from '../../i18n';
import { ltrMoney } from '../../lib/card-look';
import { useMe, useMyScope } from '../../layouts/VendorLayout';
import { ApiError, errorMessage, type RedeemPreview, type StaffMe, type WalletCardPreview } from '../../lib/api';
import { branchState, OPENING_HOURS, stateLabel, type BranchState } from '../../lib/hours';

const QR_PREFIXES = ['dvote:q1:', 'dvote:c1:'];
const BRANCH_KEY = 'dvote-till-branch';

type Rule = NonNullable<StaffMe['activeRule']>;

/** One till visit, from the scan to the result. */
type Step =
  | { kind: 'scan'; rewardOnly: boolean }
  | { kind: 'amount'; code: string }
  | { kind: 'walletRewards'; code: string; wallet: WalletCardPreview }
  | { kind: 'redeem'; code: string; preview: RedeemPreview }
  | { kind: 'collected'; points: number; amount: string; currency: string }
  | { kind: 'given'; reward: string; points: number; balance: number };

/** "380", "95.5", "95,50" → minor units (piastres), or null. Same as the staff app. */
function parseAmount(text: string): number | null {
  const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return minor > 0 ? minor : null;
}

/** Preview only, the server's formula: floor(amount / spend) × points, capped; 0 below the minimum. */
function estimatePoints(minor: number, rule: Rule): number {
  const toMinor = (v: string) => Math.round(Number(v) * 100);
  if (minor < toMinor(rule.minPurchase)) return 0;
  const points = Math.floor(minor / toMinor(rule.spendAmount)) * rule.pointsPerSpend;
  return rule.maxPointsPerPurchase === null ? points : Math.min(points, rule.maxPointsPerPurchase);
}

const money = (v: string) => v.replace(/\.00$/, '');

/** "10 EGP = 1 points". The amount stays one left-to-right run inside the Arabic line. */
function ruleLine(rule: Rule, currency: string) {
  const spend = ltrMoney(money(rule.spendAmount), currency);
  return t('till.rule', { spend: spend.amount, currency: spend.currency, points: rule.pointsPerSpend });
}

/**
 * The till: the scan → bill amount / confirm reward → done, in the dashboard.
 * Every account can use it (plain staff get only this page). The camera reads the QR, or a
 * hand scanner / the keyboard types it. Vendor and branch come from the signed-in account;
 * a merchant admin picks the branch they are working at (remembered in this browser).
 * `phone`: a paired phone, which can only scan, so no link to other pages or pairing.
 */
export function MyTill({ phone = false }: { phone?: boolean }) {
  const vendorApi = useVendorApi();
  const me = useMe();
  const scope = useMyScope();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step | null>(null);

  const [picked, setPicked] = useState<string | null>(() => {
    try {
      return localStorage.getItem(BRANCH_KEY);
    } catch {
      return null;
    }
  });
  const pick = (id: string) => {
    setPicked(id);
    try {
      localStorage.setItem(BRANCH_KEY, id);
    } catch {
      // private mode: just not remembered
    }
  };
  const branchId = me.branch?.id ?? (me.branches.length === 1 ? me.branches[0].id : me.branches.some((b) => b.id === picked) ? picked : null);
  const mustPick = !me.branch && me.branches.length > 1;
  const ready = !!branchId;

  const { data: today } = useQuery({
    queryKey: ['scans', 'today'],
    queryFn: vendorApi.scansToday,
    refetchInterval: 60_000,
  });
  // Open / closed for the branch (the branches list is for managers and admins only).
  const { data: branches } = useQuery({
    queryKey: ['branches', scope.key],
    queryFn: () => scope.branches(),
    enabled: OPENING_HOURS && me.role !== 'staff' && !phone,
    refetchInterval: 60_000,
  });
  const branch = branches?.find((b) => b.id === branchId);
  // hours switched off: no open / closed badge (the shared branches cache would still fill `branch`)
  const state = OPENING_HOURS && branch ? branchState(branch) : null;

  const done = () => {
    void qc.invalidateQueries({ queryKey: ['scans', 'today'] });
    void qc.invalidateQueries({ queryKey: ['vendor'] });
  };

  return (
    <div className="mx-auto w-full max-w-3xl pt-2">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-sm text-muted-foreground">{me.vendor.name}</div>
          <h1 className="text-xl font-black tracking-tight">{t('till.title')}</h1>
        </div>
        <div className="flex items-center gap-2">
          {mustPick ? (
            <Select value={branchId ?? undefined} onValueChange={pick}>
              <SelectTrigger className="w-52" aria-label={t('till.branch')}>
                <SelectValue placeholder={t('till.pickBranch')} />
              </SelectTrigger>
              <SelectContent>
                {me.branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : me.branch ? (
            <span className="text-sm text-muted-foreground">{me.branch.name}</span>
          ) : null}
          {state ? <StateBadge state={state} /> : null}
        </div>
      </div>

      {me.branches.length === 0 ? <ErrorAlert className="mb-4" error={t('till.noBranch')} /> : null}
      {mustPick && !branchId ? <p className="mb-4 text-sm text-muted-foreground">{t('till.pickBranchFirst')}</p> : null}

      <button
        type="button"
        disabled={!ready}
        onClick={() => setStep({ kind: 'scan', rewardOnly: false })}
        className="flex w-full flex-col items-center justify-center gap-3 rounded-2xl bg-brand px-6 py-14 text-brand-foreground shadow-sm transition hover:bg-brand-hover active:bg-brand-pressed focus-visible:ring-4 focus-visible:ring-ring/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      >
        <ScanLine className="size-9" strokeWidth={1.75} aria-hidden />
        <span className="text-2xl font-medium">{t('till.scan')}</span>
        <span className="text-sm text-brand-foreground/80">{t('till.scanHint')}</span>
      </button>

      <div className="mt-4 grid gap-4">
        <Tile
          icon={Gift}
          title={t('till.redeem')}
          hint={t('till.redeemHint')}
          disabled={!ready}
          onClick={() => setStep({ kind: 'scan', rewardOnly: true })}
        />
      </div>

      <p className="mt-4 text-center text-sm text-muted-foreground">
        {me.activeRule
          ? ruleLine(me.activeRule, me.vendor.currency)
          : t('till.noRule')}
      </p>

      {phone ? null : <PairPhone branchId={branchId} />}

      {phone ? (
        <div className="mt-10 flex items-center gap-4 rounded-xl border bg-card px-5 py-4">
          <TodayTally today={today} />
        </div>
      ) : (
        <Link to={`/activity?period=today&staff=${me.id}`} className="mt-10 flex items-center gap-4 rounded-xl border bg-card px-5 py-4 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <TodayTally today={today} />
        </Link>
      )}

      <Dialog open={!!step} onOpenChange={(o) => (o ? null : setStep(null))}>
        <DialogContent className="sm:max-w-md">
          {step ? <TillFlow key={step.kind} step={step} setStep={setStep} me={me} branchId={branchId} onDone={done} phone={phone} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TodayTally({ today }: { today: { collects: number; redemptions: number } | undefined }) {
  return (
    <>
          {/* nothing scanned yet today: the idle till gets its scene */}
          {today && !today.collects && !today.redemptions ? <BrandIllustration name="scan-and-earn" className="w-20 sm:w-24" /> : null}
          <div className="min-w-0">
            <div className="font-medium">
              {t('till.today', {
                collects: num(today?.collects ?? 0),
                redemptions: num(today?.redemptions ?? 0),
              })}
            </div>
            <div className="text-sm text-muted-foreground">{t('till.todayBy')}</div>
          </div>
    </>
  );
}

function Tile({
  icon: Icon,
  title,
  hint,
  disabled,
  onClick,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  hint: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex flex-col items-center gap-2 rounded-2xl border bg-card px-4 py-7 shadow-xs transition hover:bg-muted/50 focus-visible:ring-4 focus-visible:ring-ring/30 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Icon className="size-6 text-muted-foreground" />
      <span className="text-lg font-medium">{title}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}

const TONE: Record<BranchState, 'success' | 'warning' | 'muted'> = {
  open: 'success',
  paused: 'warning',
  closed: 'muted',
  unknown: 'muted',
};

function StateBadge({ state }: { state: BranchState }) {
  return (
    <Badge variant={TONE[state]} className="h-7 gap-1.5 px-2.5">
      <span className={cn('size-1.5 rounded-full bg-current')} aria-hidden />
      {stateLabel(state)}
    </Badge>
  );
}

/** The dialog's content for one step. Each step is its own mount (key = kind), so state starts fresh. */
function TillFlow({
  step,
  setStep,
  me,
  branchId,
  onDone,
  phone,
}: {
  step: Step;
  setStep: (s: Step | null) => void;
  me: StaffMe;
  branchId: string | null;
  onDone: () => void;
  phone?: boolean;
}) {
  // Vendor admins have no branch of their own: send the one picked on the till.
  const sendBranch = me.branch ? undefined : (branchId ?? undefined);
  switch (step.kind) {
    case 'scan':
      return <ScanStep step={step} setStep={setStep} branchId={sendBranch} phone={phone} />;
    case 'amount':
      return (
        <AmountStep code={step.code} rule={me.activeRule} currency={me.vendor.currency} branchId={sendBranch} setStep={setStep} onDone={onDone} />
      );
    case 'walletRewards':
      return <WalletRewardsStep code={step.code} wallet={step.wallet} setStep={setStep} />;
    case 'redeem':
      return <RedeemStep code={step.code} preview={step.preview} branchId={sendBranch} setStep={setStep} onDone={onDone} />;
    case 'collected':
      return (
        <Result
          illustration="earn-stamps"
          title={t('till.granted', { n: num(step.points) })}
          detail={t('till.grantedFor', {
            amount: money(step.amount),
            currency: step.currency,
          })}
          onNext={() => setStep(null)}
        />
      );
    case 'given':
      return (
        <Result
          illustration="reward-unlocked"
          title={t('till.given', { reward: step.reward })}
          detail={t('till.givenDetail', {
            n: num(step.points),
            balance: num(step.balance),
          })}
          onNext={() => setStep(null)}
        />
      );
  }
}

type ScanMode = 'scanner' | 'camera';
/** A whole dvote code: scanners without an Enter suffix are checked once one has arrived. */
const FULL_CODE = /^dvote:(q1|c1):[A-Za-z0-9_-]{22}$/; // 16 bytes in base64url, as the API makes them

/** A phone or tablet (a Windows touch till has a hand scanner, so it counts as a computer). */
const isHandheld = () => window.matchMedia('(pointer: coarse)').matches && !/Windows/i.test(navigator.userAgent);

/**
 * Read the customer's QR: with a hand scanner (the default on a computer: most cafés have one and no
 * camera at the till) or the camera (the default on a phone or tablet). The scanner "types" into a field that keeps focus.
 */
function ScanStep({ step, setStep, branchId, phone }: { phone?: boolean; step: Extract<Step, { kind: 'scan' }>; setStep: (s: Step) => void; branchId?: string }) {
  const vendorApi = useVendorApi();
  const [mode, setMode] = useState<ScanMode>(() => (phone || isHandheld() ? 'camera' : 'scanner'));
  const [typed, setTyped] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [camera, setCamera] = useState<CameraProblem | null>(null);
  const busy = useRef(false); // the camera sees the same QR many times a second
  const lastBad = useRef<string | null>(null);
  // allowed in the browser's site settings: start the camera again, no reload needed
  useCameraGranted(() => {
    if (camera !== 'denied') return;
    setCamera(null);
    setError(null);
  });

  async function check(raw: string) {
    const code = raw.trim();
    if (busy.current || !code || code === lastBad.current) return;
    if (!QR_PREFIXES.some((prefix) => code.startsWith(prefix))) {
      lastBad.current = code;
      setError(t('till.notDvote'));
      return;
    }
    busy.current = true;
    setChecking(true);
    setError(null);
    try {
      const preview = await vendorApi.scanPreview(code, step.rewardOnly ? 'redeem' : 'collect', branchId);
      if (!preview.usable) {
        const reason = preview.reason ?? 'wrong_qr_type';
        throw new ApiError(409, reason, errorText(reason) ?? t('common.somethingWrong'));
      }
      if (preview.purpose === 'redeem' && preview.redeem) setStep({ kind: 'redeem', code, preview: preview.redeem });
      else if (step.rewardOnly && preview.wallet) setStep({ kind: 'walletRewards', code, wallet: preview.wallet });
      else if (step.rewardOnly) throw new Error(t('till.notReward'));
      else setStep({ kind: 'amount', code });
    } catch (err) {
      lastBad.current = code;
      setError(errorMessage(err));
      // ready for the next scan: the scanner types a fresh code into an empty field
      setTyped('');
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }

  const switchMode = (next: ScanMode) => {
    setMode(next);
    setError(null);
    setCamera(null);
    lastBad.current = null;
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{step.rewardOnly ? t('till.scanRedeemTitle') : t('till.scanTitle')}</DialogTitle>
        <DialogDescription>{t('till.scanBody')}</DialogDescription>
      </DialogHeader>
      <Segmented
        size="md"
        label={t('till.scanWith')}
        value={mode}
        onChange={switchMode}
        options={[
          { value: 'scanner', label: t('till.modeScanner'), icon: BarcodeScan },
          { value: 'camera', label: t('till.modeCamera'), icon: Camera },
        ]}
      />
      {mode === 'scanner' ? (
        <ScannerInput
          value={typed}
          checking={checking}
          onChange={(v) => {
            setTyped(v);
            setError(null);
            lastBad.current = null;
          }}
          onSubmit={(v) => void check(v)}
        />
      ) : (
        <>
          {camera ? null : (
            <div className="relative">
              <QrScanner
                onCode={(c) => void check(c)}
                onBlocked={(problem) => {
                  setCamera(problem);
                  if (problem === 'missing') setError(t('till.cameraMissing'));
                }}
                paused={checking}
              />
              {checking ? (
                <div className="absolute inset-0 flex items-center justify-center rounded-2xl bg-black/45">
                  <Loader2 className="size-8 animate-spin text-white" />
                </div>
              ) : null}
            </div>
          )}
          {camera === 'denied' ? <CameraBlockedHelp /> : null}
        </>
      )}
      <ErrorAlert error={error} />
    </>
  );
}

/**
 * The hand scanner's target: a "ready" panel and the field it types into. The field keeps focus
 * (a stray click elsewhere in the dialog gives it back), Enter checks the code, and so does a
 * complete code arriving without Enter. Typing by hand works the same way.
 */
function ScannerInput({
  value,
  checking,
  onChange,
  onSubmit,
}: {
  value: string;
  checking: boolean;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    if (!FULL_CODE.test(value.trim())) return;
    const timer = window.setTimeout(() => onSubmit(value), 250);
    return () => window.clearTimeout(timer);
  }, [value, onSubmit]);

  useEffect(() => {
    if (!checking) input.current?.focus();
  }, [checking]);

  return (
    <form
      id="till-manual-code"
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(value);
      }}
    >
      <button
        type="button"
        onClick={() => input.current?.focus()}
        className={cn(
          'flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition duration-100 ease-linear',
          focused ? 'border-primary/40 bg-primary/[0.03]' : 'border-border bg-muted/40 hover:bg-muted',
        )}
      >
        <span className="relative flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground">
          {focused && !checking ? <span className="absolute inset-0 animate-ping rounded-full bg-primary/30" /> : null}
          {checking ? <Loader2 className="size-6 animate-spin" /> : <BarcodeScan className="relative size-6" />}
        </span>
        <span className="grid gap-0.5">
          <span className="font-medium">{checking ? t('till.checking') : focused ? t('till.scannerReady') : t('till.scannerPaused')}</span>
          <span className="text-sm text-muted-foreground">{focused ? t('till.scannerReadyHint') : t('till.scannerPausedHint')}</span>
        </span>
      </button>
      <Field label={t('till.codeLabel')} htmlFor="till-code" hint={t('till.codeEnterHint')}>
        <Input
          ref={input}
          id="till-code"
          dir="ltr"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="dvote:c1:…"
          value={value}
          disabled={checking}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            // clicked on empty space (not a button or field): give the scanner its box back
            if (!e.relatedTarget && !checking) {
              window.setTimeout(() => {
                const active = document.activeElement;
                if (!active || active === document.body || active.getAttribute('role') === 'dialog') input.current?.focus();
                else setFocused(false);
              }, 0);
            } else setFocused(false);
          }}
          onChange={(e) => onChange(e.target.value)}
        />
      </Field>
    </form>
  );
}

function AmountStep({
  code,
  rule,
  currency,
  branchId,
  setStep,
  onDone,
}: {
  code: string;
  rule: Rule | null;
  currency: string;
  branchId?: string;
  setStep: (s: Step) => void;
  onDone: () => void;
}) {
  const vendorApi = useVendorApi();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // One key per bill: a retry after a network error never adds points twice.
  const idempotencyKey = useRef(crypto.randomUUID()).current;
  const minor = parseAmount(text);
  const estimate = minor && rule ? estimatePoints(minor, rule) : null;

  async function grant(e: FormEvent) {
    e.preventDefault();
    if (!minor) return setError(t('till.amountInvalid'));
    setBusy(true);
    setError(null);
    try {
      const r = await vendorApi.collect({
        code,
        amount: minor / 100,
        branchId,
        idempotencyKey,
      });
      onDone();
      setStep({
        kind: 'collected',
        points: r.pointsAdded,
        amount: r.purchaseAmount,
        currency: r.currency,
      });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={grant} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{t('till.amountTitle')}</DialogTitle>
        {rule ? (
          <DialogDescription>{ruleLine(rule, currency)}</DialogDescription>
        ) : null}
      </DialogHeader>
      <div className="relative">
        <Input
          aria-label={t('till.amountLabel')}
          inputMode="decimal"
          autoFocus
          dir="ltr"
          placeholder="0"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          className="h-14 pe-16 text-center text-2xl font-semibold tabular-nums"
        />
        <span className="absolute inset-y-0 end-4 flex items-center text-sm text-muted-foreground">{currency}</span>
      </div>
      {estimate !== null ? (
        <p className="text-center text-sm text-muted-foreground">{estimate > 0 ? t('till.estimate', { n: num(estimate) }) : t('till.tooSmall')}</p>
      ) : null}
      <ErrorAlert error={error} />
      <div data-mobile-dialog-actions className="grid">
        <Button type="submit" size="lg" disabled={busy || !minor}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          {t('till.grant')}
        </Button>
      </div>
    </form>
  );
}

function WalletRewardsStep({ code, wallet, setStep }: { code: string; wallet: WalletCardPreview; setStep: (s: Step) => void }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('till.chooseReward')}</DialogTitle>
        <DialogDescription>
          {wallet.customerName ?? t('till.someone')} · {t('till.points', { n: num(wallet.balance) })}
        </DialogDescription>
      </DialogHeader>
      <div className="grid max-h-[55vh] gap-3 overflow-y-auto">
        {!wallet.rewards.length && <p className="text-sm text-muted-foreground">{t('till.noRewards')}</p>}
        {wallet.rewards.map((reward) => (
          <div key={reward.rewardId} className="flex items-center gap-3 rounded-xl border p-3">
            {reward.rewardImageUrl && <img src={reward.rewardImageUrl} alt="" className="size-14 rounded-lg object-cover" />}
            <div className="min-w-0 flex-1">
              <p className="font-medium">{reward.rewardName}</p>
              {reward.rewardNameAr && (
                <p dir="rtl" className="text-sm text-muted-foreground">
                  {reward.rewardNameAr}
                </p>
              )}
              <p className="text-sm">{t('till.points', { n: num(reward.pointsCost) })}</p>
              {!reward.usable && <p className="text-xs text-muted-foreground">{errorText(reward.reason ?? 'insufficient_points')}</p>}
            </div>
            <Button disabled={!reward.usable} onClick={() => setStep({ kind: 'redeem', code, preview: reward })}>
              {t('till.redeemChoice')}
            </Button>
          </div>
        ))}
      </div>
    </>
  );
}

function RedeemStep({
  code,
  preview: p,
  branchId,
  setStep,
  onDone,
}: {
  code: string;
  preview: RedeemPreview;
  branchId?: string;
  setStep: (s: Step) => void;
  onDone: () => void;
}) {
  const vendorApi = useVendorApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // One key per confirmation: a retry never takes points twice.
  const idempotencyKey = useRef(crypto.randomUUID()).current;

  async function give() {
    setBusy(true);
    setError(null);
    try {
      const r = await vendorApi.redeem({
        code,
        rewardId: p.rewardId,
        expectedPointsCost: p.pointsCost,
        branchId,
        idempotencyKey,
      });
      onDone();
      setStep({
        kind: 'given',
        reward: r.rewardName,
        points: r.pointsRedeemed,
        balance: r.cardBalance,
      });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('till.confirmReward')}</DialogTitle>
      </DialogHeader>
      <div className="overflow-hidden rounded-xl border">
        {p.rewardImageUrl ? <img src={p.rewardImageUrl} alt="" className="h-40 w-full bg-muted object-cover" /> : null}
        <div className="grid gap-1 p-4">
          <div className="text-lg font-semibold">{p.rewardName}</div>
          {p.rewardNameAr ? (
            <div dir="rtl" className="text-muted-foreground">
              {p.rewardNameAr}
            </div>
          ) : null}
          {p.rewardDescription ? <div className="text-sm text-muted-foreground">{p.rewardDescription}</div> : null}
          <div className="mt-1 font-semibold">{t('till.points', { n: num(p.pointsCost) })}</div>
        </div>
      </div>
      <div className="grid gap-1.5 rounded-xl border p-4 text-sm">
        <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('till.customer')}</div>
        <div className="mb-1 text-base font-semibold">{p.customerName ?? t('till.someone')}</div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">{t('till.pointsNow')}</span>
          <span className="tabular-nums">{num(p.balance)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">{t('till.pointsAfter')}</span>
          <span className="font-semibold tabular-nums">{num(p.balanceAfter)}</span>
        </div>
      </div>
      <ErrorAlert error={error} />
      <div data-mobile-dialog-actions className="grid">
        <Button size="lg" onClick={() => void give()} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          {t('till.give')}
        </Button>
        {code.startsWith('dvote:c1:') && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const fresh = await vendorApi.scanPreview(code, 'redeem', branchId);
                if (!fresh.usable || !fresh.wallet)
                  throw new ApiError(409, fresh.reason ?? 'qr_invalid', errorText(fresh.reason ?? 'qr_invalid') ?? t('common.somethingWrong'));
                setStep({ kind: 'walletRewards', code, wallet: fresh.wallet });
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('till.chooseReward')}
          </Button>
        )}
      </div>
    </>
  );
}

function Result({ title, detail, illustration, onNext }: { title: string; detail: string; illustration: IllustrationName; onNext: () => void }) {
  return (
    <div className="grid justify-items-center gap-3 py-4 text-center" aria-live="polite">
      <BrandIllustration name={illustration} />
      <DialogTitle className="text-2xl">{title}</DialogTitle>
      <DialogDescription>{detail}</DialogDescription>
      <div data-mobile-dialog-actions className="grid">
        <Button className="mt-3 w-full" size="lg" autoFocus onClick={onNext}>
          {t('till.next')}
        </Button>
      </div>
    </div>
  );
}
