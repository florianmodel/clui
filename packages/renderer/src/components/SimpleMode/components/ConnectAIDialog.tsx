import { Dialog } from '../../ui/index.js';
import { AIKeyForm } from './AIKeyForm.js';

interface Props {
  reason?: string;
  onClose: () => void;
  onConnected: () => void;
}

export function ConnectAIDialog({
  reason = 'Some features, like finding new tools and the voice assistant, use an AI service.',
  onClose,
  onConnected,
}: Props) {
  return (
    <Dialog title="Connect AI" onClose={onClose} width={460}>
      <p>{reason}</p>
      <AIKeyForm onConnected={onConnected} />
      <p className="ui-muted ui-small">
        Without AI connected you can still use tools you've already added and everything in Finder.
      </p>
    </Dialog>
  );
}
