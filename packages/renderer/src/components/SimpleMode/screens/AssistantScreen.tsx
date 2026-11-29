import { useEffect, useState } from 'react';
import type { AssistantPlan, Creation } from '@gui-bridge/shared';
import { useVoiceConversation, type VoicePhase } from '../../../voice/useVoiceConversation.js';

interface Props {
  /** Hand a tool-shaped request to the existing find-and-install flow. */
  onFindTool: (intent: string) => void;
  onTypeInstead: () => void;
  onOpenSettings: () => void;
  /** Show everything CLUI has made. */
  onOpenCreations: () => void;
}

type Making =
  | { state: 'working'; plan: AssistantPlan }
  | { state: 'done'; creation: Creation }
  | { state: 'failed'; plan: AssistantPlan; error: string };

const STATUS: Record<VoicePhase, string> = {
  idle: 'Tap to talk',
  starting: 'One moment…',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
};

export function AssistantScreen({ onFindTool, onTypeInstead, onOpenSettings, onOpenCreations }: Props) {
  const voice = useVoiceConversation();
  const [notice, setNotice] = useState<string | null>(null);
  const [making, setMaking] = useState<Making | null>(null);
  const active = voice.phase !== 'idle';

  async function makeIt(plan: AssistantPlan) {
    setMaking({ state: 'working', plan });
    const result = await voice.make();
    if (result.ok && result.creation) {
      setMaking({ state: 'done', creation: result.creation });
      void window.electronAPI.creations.open({ id: result.creation.id });
    } else {
      setMaking({ state: 'failed', plan, error: result.error ?? 'Something went wrong. Please try again.' });
    }
  }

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
    voice.stop();
    setNotice(
      plan.route === 'assistant'
        ? 'I understand what you need, but I can’t do this part on my own yet. That’s coming next.'
        : 'This is outside what I can help with right now.',
    );
  }

  // Saying "yes" to the plan is the same as pressing the button.
  useEffect(() => {
    if (voice.confirmed && voice.plan) goAhead(voice.plan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.confirmed]);

  function toggle() {
    if (making?.state === 'working') return;
    setNotice(null);
    setMaking(null);
    if (active) voice.stop();
    else void voice.start();
  }

  // The orb breathes with the microphone while listening.
  const scale = voice.phase === 'listening' ? 1 + Math.min(voice.level * 4, 0.35) : 1;

  return (
    <div style={styles.root}>
      <button
        type="button"
        onClick={toggle}
        aria-label={active ? 'Stop the conversation' : 'Start talking'}
        style={{ ...styles.orb, ...orbStyle(making?.state === 'working' ? 'thinking' : voice.phase), transform: `scale(${scale})` }}
      />
      <div style={styles.status} role="status" aria-live="polite">
        {making?.state === 'working' ? 'Making it' : STATUS[voice.phase]}
      </div>

      {making?.state === 'working' && (
        <p style={styles.said}>I’m making it now. This can take a minute or two.</p>
      )}
      {making?.state === 'done' && (
        <div style={styles.plan}>
          <div style={styles.planSummary}>It’s ready: {making.creation.title}</div>
          <div style={styles.planHint}>I opened it for you. You can find it again any time under “Made for you”.</div>
          <div style={styles.planActions}>
            <button type="button" style={styles.primaryBtn} onClick={() => void window.electronAPI.creations.open({ id: making.creation.id })}>Open it again</button>
            <button type="button" style={styles.secondaryBtn} onClick={onOpenCreations}>Made for you</button>
          </div>
        </div>
      )}
      {making?.state === 'failed' && (
        <div style={styles.plan} role="alert">
          <div style={styles.planSummary}>That didn’t work.</div>
          <div style={styles.planHint}>{making.error}</div>
          <div style={styles.planActions}>
            <button type="button" style={styles.primaryBtn} onClick={() => void makeIt(making.plan)}>Try again</button>
            <button type="button" style={styles.secondaryBtn} onClick={() => { setMaking(null); void voice.start(); }}>Start over</button>
          </div>
        </div>
      )}

      {voice.said && !notice && !making && <p style={styles.said}>{voice.said}</p>}
      {notice && <p style={styles.said}>{notice}</p>}

      {voice.error && (
        <div style={styles.error} role="alert">
          {voice.error}
          {voice.needsKey && (
            <button type="button" style={styles.linkBtn} onClick={onOpenSettings}>Open Settings</button>
          )}
        </div>
      )}

      {voice.plan && !notice && !making && (
        <div style={styles.plan}>
          <div style={styles.planSummary}>{voice.plan.summary}</div>
          {voice.plan.steps.length > 0 && (
            <ol style={styles.steps}>
              {voice.plan.steps.map((step, index) => <li key={index}>{step}</li>)}
            </ol>
          )}
          <div style={styles.planActions}>
            <button type="button" style={styles.primaryBtn} onClick={() => goAhead(voice.plan!)}>Go ahead</button>
            <button type="button" style={styles.secondaryBtn} onClick={() => { voice.stop(); void voice.start(); }}>Start over</button>
          </div>
        </div>
      )}

      <button type="button" style={styles.typeBtn} onClick={() => { voice.stop(); onTypeInstead(); }}>
        Type instead
      </button>
    </div>
  );
}

function orbStyle(phase: VoicePhase): React.CSSProperties {
  switch (phase) {
    case 'listening': return { background: 'var(--accent)', boxShadow: '0 0 0 14px rgba(var(--accent-rgb), 0.14)' };
    case 'thinking': return { background: 'var(--accent)', opacity: 0.55 };
    case 'speaking': return { background: 'var(--accent)', boxShadow: '0 0 0 22px rgba(var(--accent-rgb), 0.10)' };
    case 'starting': return { background: 'var(--surface-2)' };
    default: return { background: 'var(--surface-2)', border: '1px solid var(--border)' };
  }
}

const styles: Record<string, React.CSSProperties> = {
  root: {
    flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    gap: 18, padding: '32px 24px', textAlign: 'center',
  },
  orb: {
    width: 132, height: 132, borderRadius: '50%', border: 'none', cursor: 'pointer',
    transition: 'transform 0.08s linear, box-shadow 0.3s ease, opacity 0.3s ease, background 0.3s ease',
  },
  status: { fontSize: 13, color: 'var(--text-muted)', letterSpacing: '0.02em' },
  said: { maxWidth: 460, fontSize: 18, lineHeight: 1.45, color: 'var(--text)', margin: 0 },
  error: {
    maxWidth: 420, fontSize: 13, color: 'var(--red)',
    display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center',
  },
  plan: {
    width: '100%', maxWidth: 440, textAlign: 'left', padding: 18, borderRadius: 14,
    background: 'var(--surface)', border: '1px solid var(--border)',
    display: 'flex', flexDirection: 'column', gap: 12,
  },
  planSummary: { fontSize: 15, fontWeight: 600, color: 'var(--text)' },
  planHint: { fontSize: 13, lineHeight: 1.5, color: 'var(--text-muted)' },
  steps: { margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.6, color: 'var(--text-muted)' },
  planActions: { display: 'flex', gap: 8 },
  primaryBtn: {
    padding: '9px 18px', borderRadius: 8, border: 'none', background: 'var(--accent)',
    color: 'var(--bg)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  },
  secondaryBtn: {
    padding: '9px 18px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent',
    color: 'var(--text)', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit',
  },
  linkBtn: {
    background: 'transparent', border: 'none', color: 'var(--accent)', fontSize: 13,
    cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline', padding: 0,
  },
  typeBtn: {
    marginTop: 8, background: 'transparent', border: 'none', color: 'var(--text-muted)',
    fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline',
  },
};
