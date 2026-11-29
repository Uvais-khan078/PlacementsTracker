import { useEffect, useState } from 'react';
import './pwa-controls.css';

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};

type UpdateReadyEvent = CustomEvent<{ applyUpdate: () => void }>;

export default function PwaControls() {
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [updateReady, setUpdateReady] = useState<(() => void) | null>(null);

  useEffect(() => {
    const onInstall = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);
    const onUpdate = (event: Event) => setUpdateReady((event as UpdateReadyEvent).detail.applyUpdate);
    window.addEventListener('beforeinstallprompt', onInstall);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('uktech:pwa-update-ready', onUpdate);
    return () => {
      window.removeEventListener('beforeinstallprompt', onInstall);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('uktech:pwa-update-ready', onUpdate);
    };
  }, []);

  if (!installPrompt && !updateReady) return null;
  return (
    <aside className="pwa-controls" aria-label="App installation and updates" aria-live="polite">
      {updateReady && <button type="button" className="pwa-update-button" onClick={() => updateReady()}>Reload to update</button>}
      {installPrompt && <button type="button" className="pwa-install-button" onClick={async () => {
        await installPrompt.prompt();
        await installPrompt.userChoice;
        setInstallPrompt(null);
      }}>Install UKTech T&amp;P</button>}
    </aside>
  );
}
