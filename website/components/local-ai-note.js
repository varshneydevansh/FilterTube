import { Panel } from "@/components/marketing-ui";
import { Reveal } from "@/components/reveal";

// aKriti is planned, not shipped: today only Study search uses a small curated list of related words
// (docs/app/ai/LOCAL_SUGGESTIONS.md, StudySuggestions.kt). Keep this card's wording in that tense.
export function LocalAiNote() {
  return (
    <Reveal delay={160}>
      <Panel className="mt-5" innerClassName="p-6 md:p-8">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-12">
          <div>
            <h3 className="font-display text-3xl tracking-[-0.045em] text-[var(--color-ink)]">
              Coming: local AI, called aKriti
            </h3>
            <p className="mt-3 max-w-[48ch] text-base leading-7 text-[var(--color-muted)]">
              A small model that will run on your phone or computer, never on a server. What you type
              stays on your device.
            </p>
          </div>
          <div>
            <ul className="space-y-4 text-base leading-7 text-[var(--color-muted)]">
              <li className="flex gap-3">
                <span className="mt-3 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
                <span>
                  <span className="font-semibold text-[var(--color-ink)]">Filter words from a sentence. </span>
                  Type &ldquo;no horror&rdquo; and it suggests related words and phrases to review.
                </span>
              </li>
              <li className="flex gap-3">
                <span className="mt-3 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
                <span>
                  <span className="font-semibold text-[var(--color-ink)]">Similar channels. </span>
                  Find channels like the ones you blocked or allowed, so you can filter them too.
                </span>
              </li>
              <li className="flex gap-3">
                <span className="mt-3 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
                <span>
                  <span className="font-semibold text-[var(--color-ink)]">You decide. </span>
                  Every suggestion is shown to you first. Nothing is added until you accept it, and in a
                  Kids profile only a parent can accept.
                </span>
              </li>
            </ul>
            <p className="mt-5 border-t border-[color:var(--color-line)] pt-4 text-sm leading-6 text-[var(--color-muted)]">
              Today: Study search uses a small hand-picked list of related words. The aKriti model is
              not in the apps yet.
            </p>
          </div>
        </div>
      </Panel>
    </Reveal>
  );
}
