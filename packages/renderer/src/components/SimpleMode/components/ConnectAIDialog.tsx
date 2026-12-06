import { Dialog } from '../../ui/index.js';
import { AIKeyForm } from './AIKeyForm.js';
import { useT } from '../../../i18n/index.js';

interface Props {
  reason?: string;
  onClose: () => void;
  onConnected: () => void;
}

export function ConnectAIDialog({
  reason,
  onClose,
  onConnected,
}: Props) {
  const t = useT();
  return (
    <Dialog title={t('shell.connect.title')} onClose={onClose} width={460}>
      <p>{reason ?? t('shell.connect.reason')}</p>
      <AIKeyForm onConnected={onConnected} />
      <p className="ui-muted ui-small">
        {t('shell.connect.without')}
      </p>
    </Dialog>
  );
}
