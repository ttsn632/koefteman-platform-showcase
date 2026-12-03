import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion, type ProductVideo } from './productVideos';

// The head of the product window for a product with a video (productVideos.ts).
// With a picture of its own (photo, image address or menu banner): the picture on top and below it a small preview of
// the video (its poster with a play symbol); a tap on the preview puts the video on top, where it plays muted and inline
// with controls, and the picture becomes the small preview below; a tap on that brings the picture back on top (the
// video stops). Without a picture (image is the video's poster): the poster with a play button; a tap swaps in the video.
export default function ProductVideoPlayer({ video, image, name, wide = false }: { video: ProductVideo; image: string; name: string; wide?: boolean }) {
  const [playing, setPlaying] = useState(false);
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (playing) void element.current?.play()?.catch(() => {}); }, [playing]);
  const player = <video ref={element} className="drawer-product-image drawer-product-video" src={video.src} poster={video.poster}
    muted playsInline controls loop={!prefersReducedMotion()} preload="auto" aria-label={`Video: ${name}`} />;
  const picture = <img className={`drawer-product-image${wide ? ' is-banner' : ''}`} src={image} alt={wide ? '' : name} decoding="async" />;
  if (image !== video.poster) return <>
    {playing ? player : picture}
    <div className="drawer-media-thumbs">
      {playing
        ? <button type="button" className="drawer-media-thumb" onClick={() => setPlaying(false)} aria-label={`Foto von ${name} anzeigen`}>
          <img src={image} alt="" decoding="async" />
        </button>
        : <button type="button" className="drawer-media-thumb" onClick={() => setPlaying(true)} aria-label={`Video von ${name} abspielen (ohne Ton)`}>
          <img src={video.poster} alt="" decoding="async" /><span className="video-play is-small" aria-hidden="true" />
        </button>}
    </div>
  </>;
  if (playing) return player;
  return <button type="button" className="drawer-video-start" onClick={() => setPlaying(true)} aria-label={`Video von ${name} abspielen (ohne Ton)`}>
    {picture}
    <span className="video-play" aria-hidden="true" />
  </button>;
}
