"use client";

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "@phosphor-icons/react";
import { useState } from "react";

const shows = [["dal", "Dal the way my nani makes it"], ["bridge", "How bridges stay up"], ["tabla", "Tabla for beginners"], ["burger", "Stacking the biggest burger"], ["cat", "Cats against cucumbers"], ["pie", "Office pie prank"]];
const moves = [["Up", ArrowUp, 0, -1], ["Left", ArrowLeft, -1, 0], ["Right", ArrowRight, 1, 0], ["Down", ArrowDown, 0, 1]];

/** A small working model of the coming phone remote: the phone's buttons move the choice on the TV. */
export function TvRemote() {
  const [at, setAt] = useState(1);
  const [open, setOpen] = useState(false);
  function move(dx, dy) {
    setOpen(false);
    setAt((now) => {
      const x = Math.min(2, Math.max(0, (now % 3) + dx));
      const y = Math.min(1, Math.max(0, Math.floor(now / 3) + dy));
      return y * 3 + x;
    });
  }
  return (
    <div className="couch">
      <div className="telly">
        <div className="screen">
          {shows.map(([id, title], index) => (
            <div data-at={at === index || undefined} key={id}><img alt="" height="270" loading="lazy" src={`/refresh/t-${id}.webp`} width="480" /><b>{title}</b></div>
          ))}
          {open ? <div className="playing"><img alt="" height="270" src={`/refresh/t-${shows[at][0]}.webp`} width="480" /><b>{shows[at][1]}</b></div> : null}
        </div>
      </div>
      <div className="handset">
        <div aria-label="Example phone remote" className="pad" role="group">
          {moves.map(([label, Icon, dx, dy]) => <button aria-label={label} className={label.toLowerCase()} key={label} onClick={() => move(dx, dy)} type="button"><Icon aria-hidden="true" size={22} weight="bold" /></button>)}
          <button className="ok" onClick={() => setOpen((now) => !now)} type="button">{open ? "Back" : "OK"}</button>
        </div>
        <output className="sr-only">{open ? "Playing" : "Chosen"}: {shows[at][1]}</output>
      </div>
    </div>
  );
}
