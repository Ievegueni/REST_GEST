import { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff } from 'lucide-react';
import { buttonCls, inputCls, secondaryCls } from '../../components/ui';
import { t } from '../../i18n';

/** Código como o servidor o guarda: só letras e números, maiúsculas. */
const clean = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, '');
const SCAN_MS = 200;

/**
 * Lê o código da pulseira: câmara (QR, jsQR carregado só aqui), ou campo de texto
 * (escrito à mão ou por um leitor USB/Bluetooth, que "escreve" o código e carrega Enter).
 */
export function Scanner({ onCode, label }: { onCode: (code: string) => void; label?: string }) {
  const [camera, setCamera] = useState(true);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let alive = true;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    (async () => {
      try {
        const [{ default: jsQR }, s] = await Promise.all([
          import('jsqr'),
          navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }),
        ]);
        stream = s;
        if (!alive || !video.current) return;
        video.current.srcObject = s;
        await video.current.play();
        const tick = () => {
          const v = video.current;
          if (!alive || !v || !ctx) return;
          if (v.videoWidth) {
            canvas.width = v.videoWidth;
            canvas.height = v.videoHeight;
            ctx.drawImage(v, 0, 0);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
            const code = qr && clean(qr.data);
            if (code) return onCode(code);
          }
          timer = window.setTimeout(tick, SCAN_MS);
        };
        tick();
      } catch {
        if (alive) setError(t('wb.cameraError'));
      }
    })();
    return () => {
      alive = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [camera, onCode]);

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-500">{t('wb.scanHint')}</p>
      {camera && !error && (
        <video
          ref={video}
          muted
          playsInline
          className="aspect-square w-full max-w-sm rounded-xl bg-black object-cover"
        />
      )}
      {error && <p className="text-sm text-amber-700">{error}</p>}
      <form
        className="flex max-w-sm gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const code = clean(text);
          if (code) onCode(code);
          setText('');
        }}
      >
        <input
          className={inputCls}
          aria-label={t('wb.code')}
          placeholder={label ?? t('wb.code')}
          autoCapitalize="characters"
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button className={buttonCls}>OK</button>
        <button
          type="button"
          className={secondaryCls}
          aria-label={t('wb.camera')}
          onClick={() => {
            setError('');
            setCamera(!camera);
          }}
        >
          {camera ? <CameraOff className="size-4" /> : <Camera className="size-4" />}
        </button>
      </form>
    </div>
  );
}
