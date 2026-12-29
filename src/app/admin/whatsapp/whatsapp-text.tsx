/* eslint @next/next/no-img-element: off -- previews use the existing media library URLs. */
import own from "./whatsapp.module.css";

function renderWhatsAppLine(line: string) {
  const parts = line.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g);
  return parts.map((part, idx) => {
    const dbl = /^\*\*([^*\n]+)\*\*$/.exec(part);
    if (dbl) return <strong key={idx} className={own.bold}>{dbl[1]}</strong>;
    const sgl = /^\*([^*\n]+)\*$/.exec(part);
    if (sgl) return <strong key={idx} className={own.bold}>{sgl[1]}</strong>;
    return part;
  });
}

/**
 * A WhatsApp message as the phone shows it. The backend (helpers/whatsappQueue.js messageText)
 * puts the subject on the first line as *subject* and converts **bold** to *bold*; WhatsApp shows
 * those bold, so the admin sees bold text here too, never the asterisks.
 */
export function WhatsappText({ text, media }: { text: string; media?: { kind: "image" | "video"; url: string } }) {
  return <>{media && (media.kind === "video" ? <video src={media.url} controls preload="metadata" style={{ maxWidth: "100%", maxHeight: 240 }} /> : <img src={media.url} alt="WhatsApp media" loading="lazy" style={{ maxWidth: "100%", maxHeight: 240 }} />)}<p className={own.message}>{text.split("\n").map((line, index) => (
    <span key={index}>{index > 0 && "\n"}{renderWhatsAppLine(line)}</span>
  ))}</p></>;
}
