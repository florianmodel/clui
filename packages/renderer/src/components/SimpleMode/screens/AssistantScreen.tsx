import { useEffect, useState } from 'react';
import type { AssistantPlan, Creation } from '@gui-bridge/shared';
import { useVoiceConversation, type VoicePhase } from '../../../voice/useVoiceConversation.js';
import { Button, Disclosure, Notice, Progress } from '../../ui/index.js';
import { VoiceOrb } from '../components/VoiceOrb.js';
import { useT } from '../../../i18n/index.js';
import './AssistantScreen.css';

interface Props {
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
  | { state: 'working'; plan: AssistantPlan; kind: Kind }
  | { state: 'done'; creation: Creation; answer?: string }
  | { state: 'failed'; plan: AssistantPlan; kind: Kind; error: string };

const STATUS = {
  idle: 'assistant.status.idle',
  starting: 'assistant.status.starting',
  listening: 'assistant.status.listening',
  thinking: 'assistant.status.thinking',
  speaking: 'assistant.status.speaking',
} as const satisfies Record<VoicePhase, string>;

export function AssistantScreen({ onFindTool, onOpenPage, onTypeInstead, onNeedKey, onCreated }: Props) {
  const t = useT();
  const voice = useVoiceConversation();
  const [notice, setNotice] = useState<string | null>(null);
  const [making, setMaking] = useState<Making | null>(null);
  const active = voice.phase !== 'idle';
  const working = making?.state === 'working';

  async function makeIt(plan: AssistantPlan) {
    setMaking({ state: 'working', plan, kind: 'build' });
    const result = await voice.make();
    if (result.ok && result.creation) {
      setMaking({ state: 'done', creation: result.creation });
      onCreated(result.creation);
      onOpenPage(result.creation.id);
    } else {
      setMaking({ state: 'failed', plan, kind: 'build', error: result.error ?? '' });
    }
  }

  async function doIt(plan: AssistantPlan) {
    setMaking({ state: 'working', plan, kind: 'task' });
    const result = await voice.doTask();
    if (result.ok && result.creation) {
      setMaking({ state: 'done', creation: result.creation, answer: result.answer });
      onCreated(result.creation);
    } else if ('canceled' in result && result.canceled) {
      // No files chosen: back to the plan, nothing lost.
      setMaking(null);
    } else {
      setMaking({ state: 'failed', plan, kind: 'task', error: result.error ?? '' });
    }
  }

  const retry = (failed: { plan: AssistantPlan; kind: Kind }) => void (failed.kind === 'build' ? makeIt(failed.plan) : doIt(failed.plan));

  function goAhead(plan: AssistantPlan) {
    if (plan.route === 'tool' && plan.searchQuery) {
      voice.stop();
      onFindTool(plan.searchQuery, plan.summary);
      return;
    }
    if (plan.route === 'build') {
      void makeIt(plan);
      return;
    }
    if (plan.route === 'assistant') {
      void doIt(plan);
      return;
    }
    voice.stop();
    setNotice(t('assistant.cannotHelp'));
  }

  // Saying "yes" to the plan is the same as pressing the button, once the
  // assistant has finished saying its last sentence.
  useEffect(() => {
    if (!voice.confirmed || !voice.plan) return;
    const plan = voice.plan;
    let cancelled = false;
    void voice.finishSpeaking().then(() => { if (!cancelled) goAhead(plan); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.confirmed]);

  // No key: hand over to the Connect AI dialog instead of showing a dead end.
  useEffect(() => {
    if (voice.needsKey) {
      voice.stop();
      onNeedKey();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.needsKey]);

  function toggle() {
    if (working) return;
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

      <VoiceOrb phase={phase} level={voice.level} onClick={toggle} label={voice.phase === 'speaking' ? t('assistant.orb.interrupt') : active ? t('assistant.orb.stop') : t('assistant.orb.start')} />
      <div className="assistant__status" role="status" aria-live="polite">
        {working ? (making.kind === 'build' ? t('assistant.status.making') : t('assistant.status.working')) : t(STATUS[voice.phase])}
      </div>

      {voice.said && idle && <p className="assistant__said">{voice.said}</p>}

      {working && (
        <div className="assistant__card">
          <Progress label={making.kind === 'build' ? t('assistant.makingPage') : t('assistant.status.working')} />
          <p className="ui-small ui-muted">
            {making.kind === 'task' && making.plan.needsFiles ? `${t('assistant.chooseFiles')} ` : ''}
            {t('assistant.takesAWhile')}
          </p>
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
          {making.error && <Disclosure label={t('assistant.details')}><p className="ui-small ui-muted ui-mono">{making.error}</p></Disclosure>}
          <div className="assistant__actions" style={{ marginTop: 12 }}>
            <Button variant="primary" onClick={() => retry(making)}>{t('common.tryAgain')}</Button>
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
            <Button variant="primary" onClick={() => goAhead(voice.plan!)}>{t('assistant.goAhead')}</Button>
            <Button onClick={() => { voice.stop(); void voice.start(); }}>{t('assistant.startOver')}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
