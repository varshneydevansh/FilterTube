import Link from "next/link";

import { EqualizerLine } from "@/components/refresh/equalizer-line";
import { TvRemote } from "@/components/refresh/tv-remote";

function Shot({ name, alt, height = 1437 }) {
  return <img alt={alt} height={height} loading="lazy" src={`/refresh/s-${name}.webp`} width="640" />;
}

const ways = [
  { id: "main", tone: "w1", title: "Main", body: "Everyday watching, without the parts you’d rather skip.", points: ["Block words, channels, Shorts, comments and categories", "Or allow only the channels you trust", "Skip videos labelled as made with AI", "Search with filters it remembers"], link: ["How filtering works", "#whitelist"], shot: ["filters", "Switches that hide Clips, the home feed and comments"] },
  { id: "kids", tone: "w2", title: "Kids", body: "A separate space, with rules a parent sets.", points: ["A profile, PIN and daily time for each child", "Block words, or allow only approved channels", "Change the rules from your own phone", "A child’s PIN never opens parent settings"], link: ["Set up for a child", "/kids"], shot: ["kids", "Kids Mode, with the words prank and scary blocked"] },
  { id: "study", tone: "w3", title: "Study", body: "Say what you’re learning. Only that shows up.", points: ["Study rounds with real breaks", "A timetable that starts and stops by itself", "415 ready-made packs for 81 countries: exams, school, degrees and interviews"], link: ["Plan your study", "/study"], shot: ["studyplan", "A study plan from 4 to 6 PM on weekdays"] },
  { id: "limits", tone: "w4", title: "App controls", body: "Set a limit on other apps, and it holds.", points: ["Limit by minutes or opens, or block an app", "Stop only the short videos inside an app", "Kriti can ask why you’re opening it", "Quick Lock, focus timer and streaks", "A child can ask a parent for more time"], note: "Other apps: Android. Websites: the browser extension. On iPhone and iPad it covers short videos inside FilterTube.", link: ["See App controls", "/android#app-controls"], shot: ["appweek", "Your week in App controls: short videos counted each day and by app"] },
];

export function FourWays() {
  return (
    <section id="ways">
      <div className="wrap">
        <h2>Open it one of four ways</h2>
        <p className="lead">Each person’s profile can start where it suits them. A parent can keep a device on just one.</p>
        <div className="ways">
          {ways.map((way) => (
            <article className={`way ${way.tone}`} id={way.id} key={way.id}>
              <div className="t">
                <h3>{way.title}</h3>
                <p>{way.body}</p>
                <ul>{way.points.map((point) => <li key={point}>{point}</li>)}</ul>
                {way.note ? <p className="note" style={{ margin: "0 0 12px" }}>{way.note}</p> : null}
                <Link className="text-link" href={way.link[1]}>{way.link[0]}</Link>
              </div>
              <div className="shot"><Shot alt={way.shot[1]} name={way.shot[0]} /></div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export function NotesSection() {
  return (
    <section id="notes">
      <div className="wrap notes">
        <div className="screens">
          <div className="phone"><Shot alt="A video playing, with a small card that says Saved, 0:58" height={1392} name="notesaved" /></div>
          <div className="phone"><Shot alt="My notes, listing saved moments with their times" height={1392} name="notes" /></div>
        </div>
        <div>
          <h2>Save a moment, keep watching</h2>
          <p className="lead">One button on the player keeps the picture, the time and the words spoken. The video doesn’t stop.</p>
          <ul className="points">
            <li><b>Find it later</b> by what you wrote or what was said.</li>
            <li><b>Go over it again,</b> starting with what you didn’t understand.</li>
            <li><b>Take it with you</b> as a PDF or Word file.</li>
          </ul>
          <p className="note" style={{ marginTop: 22 }}>Children’s profiles have notes only in Study.</p>
        </div>
      </div>
    </section>
  );
}

const sangeet = [
  ["More to hear", "Podcasts, radio, LibriVox audiobooks and the Internet Archive"],
  ["Your own music", "Files on your device, or your own music server"],
  ["Smooth playing", "Crossfade, gapless play, even volume, pitch and speed"],
  ["Words", "Lyrics, and lyric cards to share"],
  ["Bring your playlists", "Import them, then sort with folders and tags"],
  ["Lossless", "When a source has it. Off until you turn it on"],
];

export function SangeetSection() {
  return (
    <section className="sangeet" id="sangeet">
      <div className="wrap">
        <div className="sg">
          <div>
            <h2>Sangeet, for music and listening</h2>
            <p className="lead">Shape the sound the way you like it. The same controls work for videos too.</p>
            <EqualizerLine />
          </div>
          <img alt="Kriti listening with headphones" className="kr" height="300" loading="lazy" src="/refresh/m-music.webp" width="198" />
        </div>
        <ul className="sgl">{sangeet.map(([title, body]) => <li key={title}><b>{title}</b>{body}</li>)}</ul>
      </div>
    </section>
  );
}

export function FriendsSection() {
  return (
    <section id="friends">
      <div className="wrap friends">
        <div>
          <h2>Cut down together</h2>
          <p className="lead">Invite up to 10 friends with a link or code, and compare one number a week: fewest short videos, or most focus time.</p>
          <ul className="points">
            <li>Friends see daily totals. Never your apps or videos.</li>
            <li>Messages are encrypted on your device. A small relay passes them on and can’t read them.</li>
            <li>Friends isn’t available in children’s profiles.</li>
          </ul>
        </div>
        <div className="crop"><div className="phone"><Shot alt="Friends ranked by focus time this week" height={1392} name="friends" /></div></div>
      </div>
    </section>
  );
}

export function BigScreen() {
  return (
    <section className="big" id="tv">
      <div className="wrap">
        <div className="duo">
          <div>
            <h2>On the big screen too</h2>
            <p className="lead">FilterTube is on Android TV and Google TV today, with Main, Kids and the same rules as your phone.</p>
            <Link className="text-link" href="/android-tv">See the TV app</Link>
          </div>
          <div>
            <h3>Coming soon: your phone as the remote</h3>
            <p>Press buttons and type on the TV from your phone, over the same Wi-Fi. The TV asks before it lets a phone in. Try the idea here.</p>
          </div>
        </div>
        <TvRemote />
      </div>
    </section>
  );
}
