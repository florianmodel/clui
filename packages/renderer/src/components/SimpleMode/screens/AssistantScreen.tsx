import { ReportProblem } from '../../common/FeedbackSection.js';
import { useEffect, useRef, useState } from 'react';
import type { AssistantDoResponse, AssistantPlanOffer, Creation } from '@gui-bridge/shared';
import { useVoiceConversation, type VoicePhase } from '../../../voice/useVoiceConversation.js';
import { Button, Disclosure, Notice, Progress } from '../../ui/index.js';
import { VoiceOrb } from '../components/VoiceOrb.js';
import { useT } from '../../../i18n/index.js';
import './AssistantScreen.css';

interface Props {
  /** Open the microphone as soon as the screen mounts. */
  autoStart?: boolean;
  /** Hand a tool-shaped request to the find-and-install flow, with the plan's goal in the person's words. */
  onFindTool: (intent: string, goal: string) => void;
  /** Show a made page inside CLUI. */
  onOpenPage: (creationId: string) => void;
  /** Return to the home screen to type instead. */
  onTypeInstead: () => void;
  /** No AI key is set: the coordinator opens "Connect AI". */
  onNeedKey: () => void;
  /** A page was made; the coordinator refreshes Your things. */
  onCreated: (creation: Creation) => void;
}

/** "build" makes a page; "task" reads, checks or writes and keeps the answer as a page. */
type Kind = 'build' | 'task';

type Making =
  | { state: 'working'; plan: AssistantPlanOffer; kind: Kind }
  | { state: 'done'; creation: Creation; answer?: string }
  | { state: 'failed'; plan: AssistantPlanOffer; kind: Kind; error: string };

const STATUS = {
  idle: 'assistant.status.idle',
  starting: 'assistant.status.starting',
  listening: 'assistant.status.listening',
  thinking: 'assistant.status.thinking',
  speaking: 'assistant.status.speaking',
} as const satisfies Record<VoicePhase, string>;

export function AssistantScreen({ autoStart, onFindTool, onOpenPage, onTypeInstead, onNeedKey, onCreated }: Props) {
  const t = useT();
  const voice = useVoiceConversation();
  const { start } = voice;
  const [notice, setNotice] = useState<string | null>(null);
  const [making, setMaking] = useState<Making | null>(null);
  const [canceling, setCanceling] = useState(false);
  const attempt = useRef(0);
  const running = useRef(false);
  const active = voice.phase !== 'idle';
  const working = making?.state === 'working';

  useEffect(() => () => { attempt.current += 1; }, []);
  useEffect(() => {
    if (autoStart) void start();
  }, [autoStart, start]);

  async function generate(plan: AssistantPlanOffer, kind: Kind) {
    if (running.current) return;
    running.current = true;
    const request = ++attempt.current;
    setMaking({ state: 'working', plan, kind });
    const result: AssistantDoResponse = await (kind === 'build' ? voice.make(plan.id) : voice.doTask(plan.id));
    if (request !== attempt.current) return;
    running.current = false;
    setCanceling(false);
    if (result.ok && result.creation) {
      setMaking({ state: 'done', creation: result.creation, answer: result.answer });
      onCreated(result.creation);
      if (kind === 'build') onOpenPage(result.creation.id);
    } else if (result.canceled) {
      setMaking(null);
    } else {
      setMaking({ state: 'failed', plan, kind, error: result.error ?? '' });
    }
  }

  async function cancel() {
    if (canceling) return;
    setCanceling(true);
    try { await voice.cancel(); } catch { setCanceling(false); }
  }

  function goAhead(plan: AssistantPlanOffer) {
    if (!voice.canApprove(plan.id)) return;
    if (plan.route === 'tool' && plan.searchQuery) {
      voice.stop();
      onFindTool(plan.searchQuery, plan.title || '');
      return;
    }
    if (plan.route === 'build') {
      void generate(plan, 'build');
      return;
    }
    if (plan.route === 'assistant') {
      void generate(plan, 'task');
      return;
    }
    voice.stop();
    setNotice(t('assistant.cannotHelp'));
  }

  // Saying "yes" to the plan is the same as pressing the button, once the
  // assistant has finished saying its last sentence.
  useEffect(() => {
    if (!voice.confirmed || !voice.plan || voice.checkingPlan) return;
    const plan = voice.plan;
    let cancelled = false;
    void voice.finishSpeaking().then(() => { if (!cancelled) goAhead(plan); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.confirmed, voice.plan?.id, voice.checkingPlan]);

  // No key: hand over to the Connect AI dialog instead of showing a dead end.
  useEffect(() => {
    if (voice.needsKey) {
      voice.stop();
      onNeedKey();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.needsKey]);

  function toggle() {
    if (working) { void cancel(); return; }
    // While it talks, a tap cuts in; otherwise it starts or ends the conversation.
    if (voice.phase === 'speaking') { voice.interrupt(); return; }
    setNotice(null);
    setMaking(null);
    if (active) voice.stop();
    else void voice.start();
  }

  const phase: VoicePhase = working ? 'thinking' : voice.phase;
  const idle = !making && !notice;

  return (
    <div className="assistant">
      <Button className="assistant__back" variant="ghost" size="sm" icon="back" onClick={() => { voice.stop(); onTypeInstead(); }}>
        {t('assistant.typeInstead')}
      </Button>

      <VoiceOrb phase={phase} level={voice.level} onClick={toggle} label={working ? t('common.cancel') : voice.phase === 'speaking' ? t('assistant.orb.interrupt') : active ? t('assistant.orb.stop') : t('assistant.orb.start')} />
      <div className="assistant__status" role="status" aria-live="polite">
        {working ? (making.kind === 'build' ? t('assistant.status.making') : t('assistant.status.working')) : t(STATUS[voice.phase])}
      </div>

      {voice.said && idle && <p className="assistant__said">{voice.said}</p>}

      {voice.transcript.some((entry) => entry.heard) && (
        <div className="assistant__card">
          <Disclosure label={t('assistant.transcript')}>
            <ol className="assistant__transcript">
              {voice.transcript.map((entry) => (
                <li key={entry.turn}>
                  {entry.heard && <p><strong>{t('assistant.transcript.you')}</strong> {entry.heard}</p>}
                  {entry.said && <p><strong>{t('assistant.transcript.assistant')}</strong> {entry.said}</p>}
                </li>
              ))}
            </ol>
          </Disclosure>
        </div>
      )}

      {working && (
        <div className="assistant__card">
          <Progress label={making.kind === 'build' ? t('assistant.makingPage') : t('assistant.status.working')} />
          <p className="ui-small ui-muted">
            {making.kind === 'task' && making.plan.needsFiles ? `${t('assistant.chooseFiles')} ` : ''}
            {t('assistant.takesAWhile')}
          </p>
          <div className="assistant__actions">
            <Button disabled={canceling} onClick={() => void cancel()}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}

      {making?.state === 'done' && making.answer !== undefined && (
        <div className="ui-card assistant__card assistant__card--wide">
          <div className="ui-h3">{making.creation.title}</div>
          <div className="assistant__answer">{making.answer}</div>
          <p className="ui-small ui-muted">{t('assistant.alsoKept')}</p>
          <div className="assistant__actions">
            <Button variant="primary" onClick={() => void window.electronAPI.clipboard.write(making.answer ?? '')}>{t('assistant.copy')}</Button>
            <Button onClick={() => onOpenPage(making.creation.id)}>{t('assistant.openAsPage')}</Button>
            <Button onClick={() => { setMaking(null); void voice.start(); }}>{t('assistant.somethingElse')}</Button>
          </div>
        </div>
      )}

      {making?.state === 'done' && making.answer === undefined && (
        <div className="ui-card assistant__card">
          <div className="ui-h3">{t('assistant.ready', { title: making.creation.title })}</div>
          <p className="ui-small ui-muted">{t('assistant.findAgain')}</p>
          <div className="assistant__actions">
            <Button variant="primary" onClick={() => onOpenPage(making.creation.id)}>{t('assistant.open')}</Button>
          </div>
        </div>
      )}

      {making?.state === 'failed' && (
        <div className="assistant__notice">
          <Notice tone="danger">
            {making.kind === 'build'
              ? t('assistant.buildFailed')
              : t('assistant.taskFailed')}
          </Notice>
          <ReportProblem area="assistant" error={making.error} />
          {making.error && <Disclosure label={t('assistant.details')}><p className="ui-small ui-muted ui-mono">{making.error}</p></Disclosure>}
          <div className="assistant__actions" style={{ marginTop: 12 }}>
            <Button variant="primary" onClick={() => void generate(making.plan, making.kind)}>{t('common.tryAgain')}</Button>
            <Button onClick={() => { setMaking(null); void voice.start(); }}>{t('assistant.startOver')}</Button>
          </div>
        </div>
      )}

      {notice && (
        <div className="assistant__card">
          <p className="assistant__said">{notice}</p>
          <div className="assistant__actions" style={{ justifyContent: 'center' }}>
            <Button variant="primary" onClick={() => { voice.stop(); onTypeInstead(); }}>{t('assistant.typeItInstead')}</Button>
          </div>
        </div>
      )}

      {voice.error && !voice.needsKey && (
        <div className="assistant__notice">
          <Notice tone="danger">{t('assistant.conversationFailed')}</Notice>
          <ReportProblem area="voice" error={voice.error} />
          <Disclosure label={t('assistant.details')}><p className="ui-small ui-muted ui-mono">{voice.error}</p></Disclosure>
        </div>
      )}

      {voice.plan && idle && (
        <div className="ui-card assistant__card">
          <div className="ui-h3">{voice.plan.summary}</div>
          {voice.plan.steps.length > 0 && (
            <ol className="assistant__steps">
              {voice.plan.steps.map((step, index) => <li key={index}>{step}</li>)}
            </ol>
          )}
          <div className="assistant__actions">
            <Button variant="primary" disabled={voice.checkingPlan} onClick={() => goAhead(voice.plan!)}>{t('assistant.goAhead')}</Button>
            <Button onClick={() => { voice.stop(); void voice.start(); }}>{t('assistant.startOver')}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
