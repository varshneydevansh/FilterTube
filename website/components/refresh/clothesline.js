"use client";

import { useEffect, useRef, useState } from "react";

const videos = [
  ["burger", "Stacking the biggest burger", "Short · Big Bites", "short"],
  ["dal", "Dal the way my nani makes it", "Nani’s Kitchen"],
  ["pie", "Office prank gone wrong", "Prank Hour", "prank"],
  ["bridge", "How bridges stay up", "Small Physics"],
  ["ad", "Buy this now!", "Advert", "ad"],
  ["chilli", "I ate 100 chillies", "Loud Larry", "larry"],
  ["tabla", "Tabla for beginners, lesson 4", "Riyaz at Home"],
  ["cat", "Cats against cucumbers", "Short · Big Bites", "short"],
];
const rules = [["ad", "Ads"], ["prank", "The word “prank”"], ["larry", "Loud Larry’s channel"], ["short", "Shorts"]];
const trusted = ["dal", "bridge"];

/** A feed hung out on a line: pick what should go, and it drops off. Sits at the foot of the home hero. */
export function Clothesline() {
  const line = useRef(null);
  const [size, setSize] = useState(null);
  const [off, setOff] = useState([]);
  const [only, setOnly] = useState(false);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize(entry.contentRect.width));
    observer.observe(line.current);
    return () => observer.disconnect();
  }, []);

  const W = size ?? 1440;
  const phone = W < 760;
  const width = phone ? 126 : Math.min(190, W * 0.142);
  const gap = phone ? 10 : Math.min(22, W * 0.013);
  const sag = phone ? 22 : 46;
  const top = phone ? 14 : 22;
  const y = (x) => top + sag * (1 - ((x - W / 2) / (W / 2)) ** 2);
  const rope = `M-20 ${y(-20)} Q${W / 2} ${top + sag * 2} ${W + 20} ${y(W + 20)}`;
  const place = (count, index) => W / 2 + (index - (count - 1) / 2) * (width + gap);
  const gets = ([id, , , rule]) => (only ? trusted.includes(id) : !off.includes(rule));
  const live = videos.filter(gets);
  const gone = videos.length - live.length;

  return (
    <div className="line-scene">
      <div aria-hidden="true" className="lineup" ref={line} style={{ "--w": `${width}px`, visibility: size ? "visible" : "hidden" }}>
        <svg>
          <path d={rope} fill="none" stroke="#7a55c7" strokeLinecap="round" strokeWidth="5" />
          <path d={rope} fill="none" stroke="#a98be6" strokeDasharray="26 9" strokeLinecap="round" strokeWidth="1.6" />
        </svg>
        {videos.map((video, index) => {
          const [id, title, channel] = video;
          const hidden = !gets(video);
          const x = hidden ? place(videos.length, index) : place(live.length, live.indexOf(video));
          const transform = hidden
            ? `translate(${x - width / 2}px,${y(x) + 266}px) rotate(${index % 2 ? 24 : -24}deg)`
            : `translate(${x - width / 2}px,${y(x) + 6}px) rotate(${((x - W / 2) / (W / 2)) * 2.4}deg)`;
          return (
            <div className={`peg${hidden ? " off" : ""}`} key={id} style={{ "--d": `${-index * 0.9}s`, transform }}>
              <div>
                {id === "ad" ? (
                  <svg style={{ position: "static", width: "100%", height: "auto", borderRadius: 9, background: "#ffd84d" }} viewBox="0 0 480 270">
                    <text fill="#1b1a18" fontFamily="var(--font-display)" fontSize="120" fontWeight="800" letterSpacing="-6" textAnchor="middle" x="240" y="172">SALE</text>
                  </svg>
                ) : <img alt="" height="270" loading="lazy" src={`/refresh/t-${id}.webp`} width="480" />}
                <b>{title}</b><span>{channel}</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="ground">
        <img alt="Kriti waving" className="k" height="460" loading="lazy" src="/refresh/m-kp01.webp" width="312" />
        <div className="rules">
          <p id="try-rules">Try it. What should go?</p>
          <div aria-labelledby="try-rules" className="chips" role="group">
            {rules.map(([id, label]) => (
              <button aria-pressed={!only && off.includes(id)} key={id} onClick={() => { setOnly(false); setOff((now) => (now.includes(id) && !only ? now.filter((rule) => rule !== id) : only ? [id] : [...now, id])); }} type="button">{label}</button>
            ))}
            <button aria-pressed={only} className="only" onClick={() => setOnly((now) => !now)} type="button">Allow only two channels</button>
          </div>
          <output>{only ? "Only Nani’s Kitchen and Small Physics get in." : !gone ? `${live.length} videos on the line.` : off.length === rules.length ? "What’s left is yours." : `${gone} gone. ${live.length} left on the line.`}</output>
        </div>
        <img alt="Uljhan, a friendly purple tangle" className="u" height="460" loading="lazy" src="/refresh/m-ub01.webp" width="405" />
      </div>
    </div>
  );
}
