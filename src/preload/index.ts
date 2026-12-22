import { contextBridge, ipcRenderer } from 'electron';
import { API_METHODS, type Bridge, type Events } from '@shared/types';

const CHANNELS: (keyof Events)[] = ['session', 'term', 'menu', 'focusSession'];

const bridge: Record<string, unknown> = {
  platform: process.platform,
  on(channel: keyof Events, listener: (event: never) => void) {
    if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel ${channel}`);
    const handler = (_: unknown, payload: unknown) => listener(payload as never);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.off(channel, handler);
  },
};
for (const method of API_METHODS) {
  bridge[method] = async (...args: unknown[]) => {
    const result = (await ipcRenderer.invoke('api', method, args)) as { ok: true; value: unknown } | { ok: false; error: string };
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
}

contextBridge.exposeInMainWorld('boss', bridge as unknown as Bridge);
