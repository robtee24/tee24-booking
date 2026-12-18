"use client";
/**
 * Shows the certificate on the page, in browsers that can display a PDF inside a
 * page (desktop Chrome, Safari, Firefox, Edge). Phones that can't show nothing
 * here; the download and print buttons above cover them.
 */
import React from "react";

const noSubscription = () => () => {};

export function CertificatePreview({ src, title }: { src: string; title: string }) {
  // Known only in the browser: false while the page is built on the server, then the real answer.
  const show = React.useSyncExternalStore(noSubscription, () => navigator.pdfViewerEnabled === true, () => false);
  if (!show) return null;
  return <iframe src={`${src}#toolbar=0&navpanes=0&view=FitH`} title={title} className="mt-5 hidden aspect-[11/8.5] w-full rounded-apple-sm border border-apple-border bg-white sm:block" />;
}
