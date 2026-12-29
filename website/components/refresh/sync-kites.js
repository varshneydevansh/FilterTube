"use client";

import { useEffect, useRef, useState } from "react";

const kites = [
  { art: "phone", title: "Your child’s phone", waiting: "Waiting for a rule" },
  { art: "tablet", title: "iPad or tablet", waiting: "Waiting for a rule" },
  { art: "tv", title: "The family TV", waiting: "Waiting for a rule" },
  { art: "browser", title: "The computer", waiting: "Waiting for a rule" },
];
const rules = [["Hide Shorts", "Shorts hidden"], ["Block “prank”", "“prank” blocked"], ["Only chosen channels", "Chosen channels only"]];

/** Shows what device sync does: pick a rule and Kriti sends it up the strings to every linked device. */
export function SyncKites() {
  const root = useRef(null);
  const kriti = useRef(null);
  const timer = useRef(null);
  const [strings, setStrings] = useState([]);
  const [sent, setSent] = useState({ rule: null, run: 0, arrived: false });

  useEffect(() => {
    const draw = () => {
      const box = root.current.getBoundingClientRect();
      const girl = kriti.current.getBoundingClientRect();
      const hx = girl.left + girl.width * 0.87 - box.left;
      const hy = girl.top + girl.height * 0.31 - box.top;
      // Each string starts at her hand, so a rule travels along it towards the device.
      setStrings([...root.current.querySelectorAll(".tag")].map((tag) => {
        const card = tag.getBoundingClientRect();
        const x = card.left + card.width / 2 - box.left;
        const y = card.bottom - box.top - 3;
        return `M${hx} ${hy} C${hx + (x - hx) * 0.35} ${hy - 6} ${x} ${y + (hy - y) * 0.75} ${x} ${y}`;
      }));
    };
    const observer = new ResizeObserver(draw);
    observer.observe(root.current);
    observer.observe(kriti.current);
    return () => { observer.disconnect(); clearTimeout(timer.current); };
  }, []);

  function send(index) {
    clearTimeout(timer.current);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setSent((now) => ({ rule: index, run: now.run + 1, arrived: still }));
    if (!still) timer.current = setTimeout(() => setSent((now) => ({ ...now, arrived: true })), 1000);
  }

  return (
    <div className="kite-sky">
      <div className="kites" ref={root}>
        <svg aria-hidden="true">{strings.map((d) => <path d={d} fill="none" key={d} stroke="#7a55c7" strokeLinecap="round" strokeWidth="3.5" />)}</svg>
        {sent.run && !sent.arrived ? strings.map((d, index) => (
          <i aria-hidden="true" className="parcel" key={`${sent.run}-${index}`} style={{ offsetPath: `path("${d}")` }} />
        )) : null}
        {kites.map((kite) => (
          <div className="kite" key={kite.art}>
            <img alt="" height="270" loading="lazy" src={`/refresh/kite_${kite.art}_0.webp`} width="324" />
            <div className="tag"><b>{kite.title}</b><span data-on={sent.arrived || undefined}>{sent.arrived ? rules[sent.rule][1] : kite.waiting}</span></div>
          </div>
        ))}
      </div>
      <div className="sender">
        <img alt="Kriti holding a string to each device" className="getk" height="460" loading="lazy" ref={kriti} src="/refresh/m-kp01.webp" width="312" />
        <div className="rules">
          <p id="send-rule">Send a rule from your phone</p>
          <div aria-labelledby="send-rule" className="chips" role="group">
            {rules.map(([label], index) => <button aria-pressed={sent.rule === index} key={label} onClick={() => send(index)} type="button">{label}</button>)}
          </div>
          <output>{sent.arrived ? "Every linked device has it." : sent.run ? "On its way…" : "It reaches the devices you’ve linked."}</output>
        </div>
      </div>
      <img alt="" className="meadow" height="192" loading="lazy" src="/refresh/kite_meadow.webp" width="2000" />
    </div>
  );
}
