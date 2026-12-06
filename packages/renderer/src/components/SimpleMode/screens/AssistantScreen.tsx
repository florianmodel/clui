import { useEffect, useState } from 'react';
import type { AssistantPlan, Creation } from '@gui-bridge/shared';
import { useVoiceConversation, type VoicePhase } from '../../../voice/useVoiceConversation.js';
import { Button, Disclosure, Notice, Progress } from '../../ui/index.js';
import { VoiceOrb } from '../components/VoiceOrb.js';
import './AssistantScreen.css';

interface Props {
  /** Hand a tool-shaped request to the existing find-and-install flow. */
  onFindTool: (intent: string) => void;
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

const STATUS: Record<VoicePhase, string> = {
  idle: 'Tap to talk',
  starting: 'One moment…',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
};

const CANNOT_HELP = 'This is outside what I can help with right now. You can type what you need instead.';

export function AssistantScreen({ onFindTool, onTypeInstead, onNeedKey, onCreated }: Props) {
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
      void window.electronAPI.creations.open({ id: result.creation.id });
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
      onFindTool(plan.searchQuery);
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
    setNotice(CANNOT_HELP);
  }

  // Saying "yes" to the plan is the same as pressing the button.
  useEffect(() => {
    if (voice.confirmed && voice.plan) goAhead(voice.plan);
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
        Type instead
      </Button>

      <VoiceOrb phase={phase} level={voice.level} onClick={toggle} label={active ? 'Stop the conversation' : 'Start talking'} />
      <div className="assistant__status" role="status" aria-live="polite">
        {working ? (making.kind === 'build' ? 'Making it' : 'Working on it') : STATUS[voice.phase]}
      </div>

      {voice.said && idle && <p className="assistant__said">{voice.said}</p>}

      {working && (
        <div className="assistant__card">
          <Progress label={making.kind === 'build' ? 'Making your page' : 'Working on it'} />
          <p className="ui-small ui-muted">
            {making.kind === 'task' && making.plan.needsFiles ? 'Choose the files in the window that opens. ' : ''}
            This can take a minute or two. Keep this window open.
          </p>
        </div>
      )}

      {making?.state === 'done' && making.answer !== undefined && (
        <div className="ui-card assistant__card assistant__card--wide">
          <div className="ui-h3">{making.creation.title}</div>
          <div className="assistant__answer">{making.answer}</div>
          <p className="ui-small ui-muted">It’s also kept under Your things.</p>
          <div className="assistant__actions">
            <Button variant="primary" onClick={() => void window.electronAPI.clipboard.write(making.answer ?? '')}>Copy</Button>
            <Button icon="external" onClick={() => void window.electronAPI.creations.open({ id: making.creation.id })}>Open as a page</Button>
            <Button onClick={() => { setMaking(null); void voice.start(); }}>Something else</Button>
          </div>
        </div>
      )}

      {making?.state === 'done' && making.answer === undefined && (
        <div className="ui-card assistant__card">
          <div className="ui-h3">It’s ready: {making.creation.title}</div>
          <p className="ui-small ui-muted">You can find it again under Your things.</p>
          <div className="assistant__actions">
            <Button variant="primary" icon="external" onClick={() => void window.electronAPI.creations.open({ id: making.creation.id })}>Open</Button>
          </div>
        </div>
      )}

      {making?.state === 'failed' && (
        <div className="assistant__notice">
          <Notice tone="danger">
            {making.kind === 'build'
              ? 'CLUI couldn’t make your page. Try again, or start over with a different description.'
              : 'CLUI couldn’t finish this. Try again, or start over.'}
          </Notice>
          {making.error && <Disclosure label="Details"><p className="ui-small ui-muted ui-mono">{making.error}</p></Disclosure>}
          <div className="assistant__actions" style={{ marginTop: 12 }}>
            <Button variant="primary" onClick={() => retry(making)}>Try again</Button>
            <Button onClick={() => { setMaking(null); void voice.start(); }}>Start over</Button>
          </div>
        </div>
      )}

      {notice && (
        <div className="assistant__card">
          <p className="assistant__said">{notice}</p>
          <div className="assistant__actions" style={{ justifyContent: 'center' }}>
            <Button variant="primary" onClick={() => { voice.stop(); onTypeInstead(); }}>Type it instead</Button>
          </div>
        </div>
      )}

      {voice.error && !voice.needsKey && (
        <div className="assistant__notice">
          <Notice tone="danger">CLUI couldn’t keep the conversation going. Check your internet connection and microphone, then tap the circle to try again.</Notice>
          <Disclosure label="Details"><p className="ui-small ui-muted ui-mono">{voice.error}</p></Disclosure>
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
            <Button variant="primary" onClick={() => goAhead(voice.plan!)}>Go ahead</Button>
            <Button onClick={() => { voice.stop(); void voice.start(); }}>Start over</Button>
          </div>
        </div>
      )}
    </div>
  );
}
