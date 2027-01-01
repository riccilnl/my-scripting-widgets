# Wanxiang Lite — isolated utility interaction

## Observed cause, not a device trace

Official Wanxiang Lite 18.4.3 + Linux librime 1.16.1 (Octagram grammar
verified) shows the bare reverse-lookup prefix followed by
〔反查：拆分|笔画〕 and calculator input as V1+2〔计算器〕. Native candidate
selection/space commit itself does not contain these hints: lookup for
riyue includes 明 and the calculator operation commits 3. The old keyboard
passed the full preedit to the application's setMarkedText; its view
cleanup also unmarked that text directly. This is a verified text-pollution
path, not proof of the exact iPhone action causing the reported suffix.

## Product boundary

Explicit Wanxiang Lite rimeText shortcuts open a temporary native session
only on invocation. The main native session remains open with its pending
composition parked; no utility raw input or hint reaches host marked text.
Selecting a valid native result (tap, space/Enter or calculator equals)
writes that result once; unfinished/invalid expressions never commit.
The close X and explicit clear cancel and restore the main composition.
Backspace repeats stop at the empty tool, not at the ordinary document.
An existing selected range is not replaced by a speculative utility
shortcut press. Changing the host document or leaving the keyboard
discards the utility and pending main preedit rather than committing either.

The calculator uses the existing numeric surface, so signs, multiplication,
division, decimals and parentheses do not return to ordinary layout during
calculation. ABC remains available for letters/functions. No alternate
calculator, lookup dictionary or global preferences are introduced.
A/M down opens component/stroke reverse lookup; Z down (V) is the default
calculator binding, or any existing custom rimeText=V binding. Existing
configured cut/copy/paste and other action bindings are unchanged.
R (number/amount), N (date conversion), U (Unicode), and onl/orc/osj
(lunar/date/time) share the private result path. Natural typing, English
mode, 9-key and unverified alternative schemas retain the existing path.

## Verification

- Real native probe with two concurrent sessions: riyue→明, hspn→木;
  V1+2→3, V1-2→-1, V3*4→12, V6/2→3, V(2+3)*4→20,
  V1.5+2→3.5, Vg→1000000000, Vpi→3.14159265359, V2==2→true,
  Vbase255,16→FF; R123.45→壹佰贰拾叁元肆角伍分, N20270102→2027-01-02,
  U4E2D→中. Each exercised selection and cancellation (30 scenarios).
  Main input nihao unchanged throughout, then natively committed 你好.
- Native Vg contains unrelated VGA/V怪客 before the correct result; Va
  contains unrelated English only. The successful native calculator translator
  supplies paired result and expression=value candidates even for text/boolean
  results; retain the corresponding native identities, rather than treating
  arbitrary dictionary candidates or parser errors as calculated output.
- Root dispatch/CandidateViewStore/host bridge replay uses measured native
  snapshots to test prefix/invalid-expression suppression; tap/space/equals,
  duplicate/stale selections, close/switch, pending ordinary composition,
  clipboard commands, dates/times and the actual backspace repeat controller.
- Continuous filtered-candidate scrolling: one real pager gesture over
  60 native results (52 eligible, non-contiguous indices) retains its
  initial revision across three requests and can select later candidates.
- Native date/time ranking confirmed official default formats, including
  two-digit year, month/day, Chinese-number and stems-and-branches dates,
  and traditional time-of-day format. Ordinary dictionary completions are
  removed from the private result menu.
- Full JavaScript/Lua suite 164/164, no skips, including existing strict TS
  contract test. Changed TS/TSX syntactic transpilation passed. No iPhone
  operation, installation or real-device visual acceptance was performed.
