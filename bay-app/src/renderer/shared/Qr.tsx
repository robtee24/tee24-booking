import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/**
 * A QR code for something a player opens on their own phone. Nothing on a bay
 * screen can be tapped through to a web page, so links are shown this way.
 */
export function Qr({ value, size = 112, label }: { value: string; size?: number; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toString(value, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      .then((svg) => alive && setSrc(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`))
      .catch(() => alive && setSrc(null));
    return () => {
      alive = false;
    };
  }, [value]);
  if (!src) return <span className="qr" style={{ width: size, height: size }} aria-hidden />;
  return <img className="qr" src={src} width={size} height={size} alt={label} draggable={false} />;
}
