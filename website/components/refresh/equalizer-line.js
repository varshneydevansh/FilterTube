"use client";

import { useState } from "react";

const bands = ["Bass", "Voices", "Treble"];

export function EqualizerLine() {
  const [values, setValues] = useState([7, -3, 4]);
  const [a, b, c] = values.map((value) => 110 - value * 9);
  return (
    <div className="eq">
      <svg aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 900 220">
        <path d="M0 110H900" stroke="#ffffff30" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <path d={`M0 110 C60 110 80 ${a} 150 ${a} S330 ${b} 450 ${b} S640 ${c} 750 ${c} S850 110 900 110`} fill="none" stroke="#c3a8ff" strokeLinecap="round" strokeWidth="6" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="sliders">
        {bands.map((band, index) => (
          <label key={band}>{band}
            <input max="10" min="-10" onChange={(event) => setValues(values.map((value, i) => (i === index ? Number(event.target.value) : value)))} type="range" value={values[index]} />
          </label>
        ))}
      </div>
    </div>
  );
}
