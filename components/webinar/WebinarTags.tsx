import Script from "next/script";

/**
 * Loads the webinar's Google tag and Meta Pixel in production only.
 * Shared between /webinar and /webinar/watch.
 */
export default function WebinarTags({
  googleTagId,
  metaPixelId,
}: {
  googleTagId: string | null;
  metaPixelId: string | null;
}) {
  const isProd = process.env.NODE_ENV === "production";
  const tagId = isProd ? googleTagId : null;
  const pixelId = isProd ? metaPixelId : null;

  return (
    <>
      {tagId && /^G-[A-Z0-9]+$/.test(tagId) && (
        <>
          <Script src={`https://www.googletagmanager.com/gtag/js?id=${tagId}`} strategy="afterInteractive" />
          <Script id="webinar-gtag" strategy="afterInteractive">
            {`window.dataLayer = window.dataLayer || [];function gtag(){dataLayer.push(arguments);}gtag('js', new Date());gtag('config', '${tagId}');`}
          </Script>
        </>
      )}
      {pixelId && /^[0-9]+$/.test(pixelId) && (
        <Script id="webinar-meta-pixel" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixelId}');fbq('track','PageView');`}
        </Script>
      )}
    </>
  );
}
