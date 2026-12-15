import { useEffect, useState } from 'react';
import { kiosk } from '../shared/bridge';
import type { BayCheckAnswers } from '../shared/types';
import { CheckIcon } from '../shared/Icons';

/**
 * Three quick questions about the bay, asked after "Start playing" on the
 * sign-in summary (GSPro loads behind them):
 *
 *   1. Is the bay clean?                              no  -> what is there
 *   2. Was anything left behind?                      yes -> what
 *   3. Does everything appear to be in working order? no  -> what is not
 *
 * The answer that reports nothing moves straight on, so a bay in good order is
 * three taps. The other answer opens a short list to tick. The values sent are
 * the ones the server knows (lib/bay-check.ts there).
 */

const DIRTY: [string, string][] = [
  ['TRASH', 'General trash'],
  ['CANS', 'Cans'],
  ['NICOTINE_POUCHES', 'Nicotine pouches'],
  ['BROKEN_TEES', 'Broken tees'],
  ['DIRT', 'Dirt'],
  ['OTHER', 'Other'],
];
const LEFT: [string, string][] = [
  ['CLUBS', 'Clubs'],
  ['CLOTHING', 'Clothing'],
  ['HEADPHONES', 'Headphones'],
  ['ELECTRONICS', 'Electronics'],
  ['OTHER', 'Other'],
];
const BROKEN: [string, string][] = [
  ['PROJECTOR', 'Projector'],
  ['SIMULATOR', 'Simulator'],
  ['MONITOR', 'Computer monitor'],
  ['HITTING_MAT', 'Hitting mat'],
  ['SCREEN', 'Screen'],
];

type Step = 0 | 1 | 2;
const QUESTIONS = ['Is the bay clean?', 'Was anything left behind?', 'Does everything appear to be in working order?'];
/** The answer that reports a problem, per step: not clean, something left, not working. */
const PROBLEM_ANSWER: boolean[] = [false, true, false];
const DETAIL_PROMPT = ['What did you find? Tick all that apply.', 'What was left? Tick all that apply.', 'What is not working? Tick all that apply.'];
const LISTS = [DIRTY, LEFT, BROKEN];

export function BayCheckFlow({ bayNumber, sessionId }: { bayNumber: number | null; sessionId: string }) {
  const [step, setStep] = useState<Step>(0);
  /** yes / no per question; null until answered */
  const [yes, setYes] = useState<(boolean | null)[]>([null, null, null]);
  const [ticked, setTicked] = useState<string[][]>([[], [], []]);
  const [other, setOther] = useState('');
  const [sent, setSent] = useState(false);

  // A new sign-in starts from the top.
  useEffect(() => {
    setStep(0);
    setYes([null, null, null]);
    setTicked([[], [], []]);
    setOther('');
    setSent(false);
  }, [sessionId]);

  function finish(answers: (boolean | null)[]) {
    if (sent) return;
    setSent(true);
    const a: BayCheckAnswers = {
      clean: answers[0] !== false,
      dirtyItems: answers[0] === false ? ticked[0] : [],
      leftBehind: answers[1] === true,
      leftItems: answers[1] === true ? ticked[1] : [],
      leftOther: answers[1] === true && ticked[1].includes('OTHER') ? other.trim() : '',
      workingOrder: answers[2] !== false,
      brokenItems: answers[2] === false ? ticked[2] : [],
    };
    // Main closes this modal straight away and sends the answers behind it.
    void kiosk.bayCheckSubmit(a);
  }

  function next(answers = yes) {
    if (step === 2) return finish(answers);
    setStep((step + 1) as Step);
  }

  function answer(value: boolean) {
    const updated = yes.map((v, i) => (i === step ? value : v));
    setYes(updated);
    // Nothing to report: straight on to the next question.
    if (value !== PROBLEM_ANSWER[step]) next(updated);
  }

  function toggle(key: string) {
    setTicked(ticked.map((list, i) => (i !== step ? list : list.includes(key) ? list.filter((k) => k !== key) : [...list, key])));
  }

  const problem = yes[step] === PROBLEM_ANSWER[step];
  const list = LISTS[step];

  return (
    <div className="modal">
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">{bayNumber ? `Bay ${bayNumber} · ` : ''}Quick bay check · {step + 1} of 3</div>
        <h1>{QUESTIONS[step]}</h1>
        <p>{step === 0 ? 'Three quick questions before you play. Your answers help us keep the bays in good shape.' : step === 1 ? 'Anything the group before you forgot to take with them.' : 'A quick look is all we need.'}</p>
      </div>
      <div className="modal-body" style={{ textAlign: 'center' }}>
        <div className="yn">
          <button className={`yn-btn ${yes[step] === true ? 'on' : ''}`} disabled={sent} onClick={() => answer(true)}>
            Yes
          </button>
          <button className={`yn-btn ${yes[step] === false ? 'on' : ''}`} disabled={sent} onClick={() => answer(false)}>
            No
          </button>
        </div>
        {problem && (
          <>
            <div className="checks-title">{DETAIL_PROMPT[step]}</div>
            <div className="checks">
              {list.map(([key, label]) => {
                const on = ticked[step].includes(key);
                return (
                  <button key={key} className={`check ${on ? 'on' : ''}`} role="checkbox" aria-checked={on} disabled={sent} onClick={() => toggle(key)}>
                    <span className="check-box">{on ? <CheckIcon size={20} /> : null}</span>
                    {label}
                  </button>
                );
              })}
            </div>
            {step === 1 && ticked[1].includes('OTHER') && (
              <input className="input" style={{ marginTop: 14 }} autoFocus maxLength={200} placeholder="What was left? (optional)" value={other} onChange={(e) => setOther(e.target.value)} />
            )}
          </>
        )}
        <div className="step-dots" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span key={i} className={i === step ? 'on' : i < step ? 'done' : ''} />
          ))}
        </div>
      </div>
      {(step > 0 || problem) && (
        <div className="modal-foot" style={{ justifyContent: 'center' }}>
          {step > 0 && (
            <button className="btn btn-lg" disabled={sent} onClick={() => setStep((step - 1) as Step)}>
              Back
            </button>
          )}
          {problem && (
            <button className="btn btn-primary btn-lg" disabled={sent} onClick={() => next()}>
              {step === 2 ? 'Done' : 'Next'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
