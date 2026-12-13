// Built-in local fallback dictionary (160+ high-frequency English phrasal verbs,
// idioms, collocations, and short spoken expressions) used when Gemini API key is
// missing or temporarily throttled/unavailable.

const VERB_INFLECTIONS = {
  be: ['be', 'am', 'is', 'are', 'was', 'were', 'been', 'being'],
  blow: ['blow', 'blows', 'blew', 'blown', 'blowing'],
  break: ['break', 'breaks', 'broke', 'broken', 'breaking'],
  bring: ['bring', 'brings', 'brought', 'bringing'],
  call: ['call', 'calls', 'called', 'calling'],
  carry: ['carry', 'carries', 'carried', 'carrying'],
  catch: ['catch', 'catches', 'caught', 'catching'],
  check: ['check', 'checks', 'checked', 'checking'],
  clean: ['clean', 'cleans', 'cleaned', 'cleaning'],
  clear: ['clear', 'clears', 'cleared', 'clearing'],
  come: ['come', 'comes', 'came', 'coming'],
  count: ['count', 'counts', 'counted', 'counting'],
  cut: ['cut', 'cuts', 'cutting'],
  deal: ['deal', 'deals', 'dealt', 'dealing'],
  do: ['do', 'does', 'did', 'done', 'doing'],
  drop: ['drop', 'drops', 'dropped', 'dropping'],
  end: ['end', 'ends', 'ended', 'ending'],
  fall: ['fall', 'falls', 'fell', 'fallen', 'falling'],
  figure: ['figure', 'figures', 'figured', 'figuring'],
  fill: ['fill', 'fills', 'filled', 'filling'],
  find: ['find', 'finds', 'found', 'finding'],
  freak: ['freak', 'freaks', 'freaked', 'freaking'],
  get: ['get', 'gets', 'got', 'gotten', 'getting'],
  give: ['give', 'gives', 'gave', 'given', 'giving'],
  go: ['go', 'goes', 'went', 'gone', 'going'],
  grow: ['grow', 'grows', 'grew', 'grown', 'growing'],
  hand: ['hand', 'hands', 'handed', 'handing'],
  hang: ['hang', 'hangs', 'hung', 'hanging'],
  head: ['head', 'heads', 'headed', 'heading'],
  hit: ['hit', 'hits', 'hitting'],
  hold: ['hold', 'holds', 'held', 'holding'],
  keep: ['keep', 'keeps', 'kept', 'keeping'],
  kick: ['kick', 'kicks', 'kicked', 'kicking'],
  knock: ['knock', 'knocks', 'knocked', 'knocking'],
  lay: ['lay', 'lays', 'laid', 'laying'],
  leave: ['leave', 'leaves', 'left', 'leaving'],
  let: ['let', 'lets', 'letting'],
  live: ['live', 'lives', 'lived', 'living'],
  look: ['look', 'looks', 'looked', 'looking'],
  make: ['make', 'makes', 'made', 'making'],
  mess: ['mess', 'messes', 'messed', 'messing'],
  move: ['move', 'moves', 'moved', 'moving'],
  pass: ['pass', 'passes', 'passed', 'passing'],
  pay: ['pay', 'pays', 'paid', 'paying'],
  pick: ['pick', 'picks', 'picked', 'picking'],
  play: ['play', 'plays', 'played', 'playing'],
  point: ['point', 'points', 'pointed', 'pointing'],
  pull: ['pull', 'pulls', 'pulled', 'pulling'],
  put: ['put', 'puts', 'putting'],
  rip: ['rip', 'rips', 'ripped', 'ripping'],
  run: ['run', 'runs', 'ran', 'running'],
  screw: ['screw', 'screws', 'screwed', 'screwing'],
  see: ['see', 'sees', 'saw', 'seen', 'seeing'],
  set: ['set', 'sets', 'setting'],
  settle: ['settle', 'settles', 'settled', 'settling'],
  show: ['show', 'shows', 'showed', 'shown', 'showing'],
  shut: ['shut', 'shuts', 'shutting'],
  sign: ['sign', 'signs', 'signed', 'signing'],
  sit: ['sit', 'sits', 'sat', 'sitting'],
  slip: ['slip', 'slips', 'slipped', 'slipping'],
  sort: ['sort', 'sorts', 'sorted', 'sorting'],
  speak: ['speak', 'speaks', 'spoke', 'spoken', 'speaking'],
  stand: ['stand', 'stands', 'stood', 'standing'],
  step: ['step', 'steps', 'stepped', 'stepping'],
  stick: ['stick', 'sticks', 'stuck', 'sticking'],
  take: ['take', 'takes', 'took', 'taken', 'taking'],
  talk: ['talk', 'talks', 'talked', 'talking'],
  tear: ['tear', 'tears', 'tore', 'torn', 'tearing'],
  think: ['think', 'thinks', 'thought', 'thinking'],
  throw: ['throw', 'throws', 'threw', 'thrown', 'throwing'],
  try: ['try', 'tries', 'tried', 'trying'],
  turn: ['turn', 'turns', 'turned', 'turning'],
  wake: ['wake', 'wakes', 'woke', 'woken', 'waking'],
  walk: ['walk', 'walks', 'walked', 'walking'],
  watch: ['watch', 'watches', 'watched', 'watching'],
  wear: ['wear', 'wears', 'wore', 'worn', 'wearing'],
  wipe: ['wipe', 'wipes', 'wiped', 'wiped', 'wiping'],
  work: ['work', 'works', 'worked', 'working'],
  wrap: ['wrap', 'wraps', 'wrapped', 'wrapping'],
  write: ['write', 'writes', 'wrote', 'written', 'writing'],
};

// Format: [baseForm, meaningEn, separable?, subChunks?]
const RAW_ENTRIES = [
  // --- Phrasal verbs (separable & inseparable) ---
  ['put up with', 'to tolerate or endure something unpleasant', false],
  ['figure out', 'to understand or solve something after thinking', true],
  ['find out', 'to discover a fact or piece of information', true],
  ['work out', 'to exercise; to succeed or solve a problem', true],
  ['turn into', 'to transform or become something different', true],
  ['turn out', 'to happen or prove to be in the end', false],
  ['turn down', 'to reject an offer or lower the volume', true],
  ['turn up', 'to appear unexpectedly or raise the volume', true],
  ['show up', 'to arrive or appear at a place', false],
  ['give up', 'to stop trying or quit a habit', true],
  ['give in', 'to yield or surrender after resisting', false],
  ['bring up', 'to mention a topic or raise a child', true],
  ['bring back', 'to return something or recall a memory', true],
  ['break down', 'to stop working or lose emotional control', true],
  ['break up', 'to end a romantic relationship or disperse', false],
  ['break in', 'to enter illegally or make something comfortable by use', true],
  ['break out', 'to escape or start suddenly (like a rash or fire)', false],
  ['call off', 'to cancel a planned event or activity', true],
  ['carry on', 'to continue doing something', false],
  ['carry out', 'to execute or complete a task or plan', true],
  ['catch up', 'to reach the same level or share recent news', false],
  ['catch on', 'to understand finally or become popular', false],
  ['check out', 'to look closely at something or leave a hotel', true],
  ['clear up', 'to resolve confusion or become sunny', true],
  ['come across', 'to find by chance or give a certain impression', false],
  ['come up with', 'to think of an idea, plan, or excuse', false],
  ['come over', 'to visit someone at their home', false],
  ['come around', 'to change one’s mind or regain consciousness', false],
  ['come down with', 'to begin suffering from an illness', false],
  ['count on', 'to rely on or trust someone', false],
  ['cut off', 'to interrupt, disconnect, or block suddenly', true],
  ['cut back', 'to reduce spending or consumption', false],
  ['deal with', 'to handle or cope with a problem or person', false],
  ['drop by', 'to visit briefly without an appointment', false],
  ['drop off', 'to deliver someone/something or fall asleep', true],
  ['drop out', 'to leave school or a competition before finishing', false],
  ['end up', 'to finally reach a state or place unexpectedly', false],
  ['fall apart', 'to break into pieces or collapse emotionally', false],
  ['fall for', 'to be tricked by or fall in love with', false],
  ['fall behind', 'to fail to keep pace with others or a schedule', false],
  ['fill out', 'to complete a form by writing information', true],
  ['fill in', 'to supply missing info or temporarily replace someone', true],
  ['freak out', 'to panic or become extremely agitated', true],
  ['get along', 'to have a friendly relationship with someone', false],
  ['get away with', 'to escape punishment for wrongdoing', false],
  ['get over', 'to recover from an illness, shock, or heartbreak', false],
  ['get rid of', 'to throw away or eliminate something unwanted', false],
  ['get through', 'to survive a hard time or make contact by phone', false],
  ['get back at', 'to take revenge on someone', false],
  ['get out of', 'to avoid doing a duty or leave a place', false],
  ['get used to', 'to become accustomed to something', false],
  ['go through', 'to experience something difficult or examine carefully', false],
  ['go over', 'to review or examine details again', false],
  ['go off', 'to explode, ring loudly, or suddenly get angry', false],
  ['go ahead', 'to proceed or give permission to start', false],
  ['grow up', 'to mature into an adult or stop acting childish', false],
  ['hand in', 'to submit work or an assignment', true],
  ['hand over', 'to surrender or pass something to someone', true],
  ['hang out', 'to spend casual time relaxing with someone', false],
  ['hang on', 'to wait a moment or hold tightly', false],
  ['hang up', 'to end a phone call', true],
  ['head out', 'to leave a place to go somewhere', false],
  ['hit on', 'to flirt with someone romantically', false],
  ['hold on', 'to wait briefly or grip tightly', false],
  ['hold back', 'to restrain emotions or hesitate to act', true],
  ['keep up with', 'to stay at the same pace or stay informed', false],
  ['kick off', 'to begin an event or start a match', true],
  ['kick out', 'to force someone to leave a place', true],
  ['knock off', 'to stop doing something annoying or finish work', true],
  ['knock out', 'to make unconscious or amaze completely', true],
  ['lay off', 'to dismiss from a job or stop bothering someone', true],
  ['leave out', 'to omit or exclude someone or something', true],
  ['let down', 'to disappoint someone who expected more', true],
  ['live up to', 'to meet high expectations or standards', false],
  ['look after', 'to take care of someone or something', false],
  ['look down on', 'to view someone as inferior', false],
  ['look forward to', 'to anticipate something with pleasure', false],
  ['look into', 'to investigate or research a matter', false],
  ['look out', 'to be careful or watch for danger', false],
  ['look up', 'to search for information or improve', true],
  ['look up to', 'to admire and respect someone', false],
  ['make up', 'to invent a story, reconcile, or compensate', true],
  ['make out', 'to manage to see/hear or kiss passionately', true],
  ['mess up', 'to make a mistake or ruin something', true],
  ['move on', 'to leave the past behind and progress', false],
  ['pass out', 'to faint or distribute items', true],
  ['pass away', 'to die (polite expression)', false],
  ['pay off', 'to yield good results or finish paying a debt', true],
  ['pick up', 'to collect someone, learn casually, or answer a call', true],
  ['pick on', 'to repeatedly tease or bully someone', false],
  ['point out', 'to draw attention to a fact or detail', true],
  ['pull off', 'to succeed in doing something difficult', true],
  ['pull over', 'to drive a vehicle to the side of the road and stop', true],
  ['put off', 'to postpone or discourage someone', true],
  ['put on', 'to wear clothing or pretend an attitude', true],
  ['put out', 'to extinguish a fire or inconvenience someone', true],
  ['rip off', 'to cheat someone by overcharging or copying', true],
  ['run into', 'to meet someone unexpectedly or encounter a problem', false],
  ['run out of', 'to exhaust the supply of something', false],
  ['screw up', 'to make a serious mistake or ruin something', true],
  ['set up', 'to arrange, install, or frame someone', true],
  ['settle down', 'to become calm or begin a stable life', false],
  ['show off', 'to boast or display skills to impress others', true],
  ['shut down', 'to close permanently or stop operating', true],
  ['shut up', 'to stop talking (informal/rude)', false],
  ['sign up', 'to register or enroll for something', false],
  ['slip up', 'to make a small careless mistake', false],
  ['sort out', 'to organize or resolve a messy problem', true],
  ['speak up', 'to talk louder or express one’s opinion openly', false],
  ['stand out', 'to be noticeably different or impressive', false],
  ['stand up for', 'to defend or support someone or a belief', false],
  ['step up', 'to take greater responsibility or increase effort', true],
  ['stick around', 'to stay nearby and wait', false],
  ['stick to', 'to keep following a plan, rule, or topic', false],
  ['take after', 'to resemble a parent or relative', false],
  ['take off', 'to remove clothing, leave suddenly, or succeed fast', true],
  ['take on', 'to accept a challenge or responsibility', true],
  ['take out', 'to remove or go on a date with someone', true],
  ['take over', 'to assume control or responsibility', true],
  ['talk into', 'to persuade someone to do something', true],
  ['talk out of', 'to persuade someone not to do something', true],
  ['tear apart', 'to destroy completely or cause deep distress', true],
  ['think over', 'to consider something carefully before deciding', true],
  ['throw away', 'to discard as useless or waste an opportunity', true],
  ['throw up', 'to vomit', false],
  ['try on', 'to test clothing to see if it fits', true],
  ['wake up', 'to stop sleeping or become aware of reality', true],
  ['watch out', 'to be alert for immediate danger', false],
  ['wear out', 'to exhaust completely or damage through long use', true],
  ['wipe out', 'to destroy completely or leave exhausted', true],
  ['wrap up', 'to finish or conclude an activity', true],
  ['write down', 'to record information on paper', true],

  // --- Idioms & natural collocations ---
  ['worth a shot', 'worth trying even if success is uncertain', false],
  ['on the house', 'provided free of charge by a restaurant or bar', false],
  ['make sense', 'to be logical, reasonable, or understandable', false],
  ['never mind', 'forget about it; it does not matter', false],
  ['no wonder', 'it is not surprising at all', false],
  ['fair enough', 'that seems reasonable or acceptable', false],
  ['beats me', 'I have no idea at all', false],
  ['what the hell', 'expression of shock, anger, or reckless decision', false],
  ['by the way', 'incidentally; used to introduce a side remark', false],
  ['in the meantime', 'during the time before something else happens', false],
  ['for a change', 'for once; differently from the usual routine', false],
  ['out of nowhere', 'suddenly and completely unexpectedly', false],
  ['out of the blue', 'completely unexpectedly without warning', false],
  ['on purpose', 'intentionally, not by accident', false],
  ['by accident', 'unintentionally; by mistake', false],
  ['at the end of the day', 'ultimately, when everything is considered', false],
  ['in charge of', 'responsible for managing or controlling', false],
  ['fed up with', 'annoyed and tired of enduring something', false],
  ['sick and tired', 'completely frustrated or bored with something', false],
  ['piece of cake', 'something very easy to accomplish', false],
  ['break a leg', 'good luck (especially before a performance)', false],
  ['cut it out', 'stop doing that annoying thing immediately', false],
  ['get a grip', 'regain emotional control and act sensibly', false],
  ['give me a break', 'stop bothering me; used to express disbelief', false],
  ['hang in there', 'stay strong and do not give up', false],
  ['hit the road', 'to leave and start a journey', false],
  ['in hot water', 'in serious trouble', false],
  ['keep an eye on', 'to watch carefully or look after', false],
  ['lose track of', 'to stop knowing where or how much time passed', false],
  ['make up your mind', 'to reach a firm decision', false],
  ['mind your own business', 'do not interfere in private matters of others', false],
  ['no big deal', 'not a serious problem; nothing to worry about', false],
  ['no hard feelings', 'no resentment or anger after a disagreement', false],
  ['off the hook', 'freed from blame, obligation, or trouble', false],
  ['on the same page', 'having the same understanding or agreement', false],
  ['once in a while', 'occasionally, not very often', false],
  ['play it by ear', 'to decide how to act as situations develop', false],
  ['pull my leg', 'to joke with or playfully deceive someone', false],
  ['ring a bell', 'to sound faintly familiar', false],
  ['speak of the devil', 'said when someone appears right as you mention them', false],
  ['take it easy', 'relax, calm down, or do not overwork', false],
  ['take for granted', 'to fail to appreciate something valuable', false],
  ['under the weather', 'feeling slightly sick or unwell', false],
  ['up to you', 'your choice or decision to make', false],
  ['long story short', 'summarizing briefly without all details', false],
  ['so far so good', 'everything has gone well up to this point', false],
  ['big deal', 'something important (often used sarcastically)', false],
  ['kind of', 'somewhat; to a moderate degree', false],
  ['sort of', 'somewhat; loosely described as', false],
  ['as a matter of fact', 'actually; in truth', false],
  ['believe it or not', 'surprisingly, even though it sounds unlikely', false],
  ['for good', 'permanently; forever', false],
  ['in a nutshell', 'summarized in just a few words', false],
  ['it’s stuck', 'unable to move or come loose', false],
  ['its stuck', 'unable to move or come loose', false],
  ['hands down', 'easily and without any doubt', false],
  ['lose your mind', 'to go crazy or panic completely', false],
  ['have a blast', 'to have an amazingly fun time', false],
  ['have a point', 'to make a valid or reasonable argument', false],
  ['my bad', 'my mistake (casual apology)', false],
  ['suit yourself', 'do whatever you prefer (often mildly dismissive)', false],
  ['you bet', 'certainly; you’re welcome', false],
  ['knock yourself out', 'go ahead and do it as much as you want', false],
  ['cut someone some slack', 'to be less critical or strict with someone', false],
  ['yank your chain', 'to tease or play a joke on someone', false],
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFirstWordPattern(word) {
  const lower = word.toLowerCase();
  const variants = VERB_INFLECTIONS[lower];
  if (variants && variants.length > 0) {
    return `(?:${variants.map(escapeRegex).join('|')})`;
  }
  return escapeRegex(lower);
}

const COMPILED_ENTRIES = RAW_ENTRIES.map(([baseForm, meaningEn, separable]) => {
  const normalizedBase = baseForm.replace(/’/g, "'");
  const words = normalizedBase.split(/\s+/).filter(Boolean);
  const firstPat = buildFirstWordPattern(words[0]);
  const restPats = words.slice(1).map((w) => escapeRegex(w.toLowerCase()));

  let regex;
  if (separable && words.length >= 2) {
    // Match either contiguous ("figure out") or separated by 1..2 short words ("turn that bathtub into")
    const tail = restPats.join('\\s+');
    regex = new RegExp(
      `\\b(${firstPat}(?:\\s+${tail}|\\s+[a-z0-9'’-]+(?:\\s+[a-z0-9'’-]+)?\\s+${tail}))\\b`,
      'i'
    );
  } else {
    const joined = [firstPat, ...restPats].join('\\s+');
    regex = new RegExp(`\\b(${joined})\\b`, 'i');
  }

  return {
    baseForm: normalizedBase,
    meaningEn,
    separable: Boolean(separable),
    wordCount: words.length,
    regex,
  };
}).sort((a, b) => b.wordCount - a.wordCount || b.baseForm.length - a.baseForm.length);

/**
 * Extract chunks from a single subtitle line using the built-in local dictionary.
 * Returns normalized chunk objects compatible with chunk-engine.js.
 */
export function lookupFallbackChunks(text) {
  if (!text || typeof text !== 'string') return [];
  // Strip stage directions like [music] or (SIGHS) before matching
  const cleaned = text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/’/g, "'");

  const found = [];
  const usedRanges = [];

  for (const entry of COMPILED_ENTRIES) {
    const match = entry.regex.exec(cleaned);
    if (!match) continue;
    const start = match.index;
    const end = start + match[0].length;
    const overlaps = usedRanges.some(([s, e]) => start < e && end > s);
    if (overlaps) continue;

    usedRanges.push([start, end]);
    found.push({
      surface: match[1].trim(),
      baseForm: entry.baseForm,
      meaningEn: entry.meaningEn,
      subChunks: [],
      category: 'idiom_phrasal',
      source: 'fallback',
    });
    if (found.length >= 3) break;
  }

  return found;
}

/**
 * Simple local dictionary lookup for a single word or phrase when Gemini is offline.
 */
export function lookupFallbackWord(word) {
  const clean = String(word || '').trim().toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/gi, '');
  if (!clean) return null;
  for (const entry of COMPILED_ENTRIES) {
    if (entry.baseForm.toLowerCase() === clean) {
      return {
        baseForm: entry.baseForm,
        meaningEn: entry.meaningEn,
      };
    }
  }
  return null;
}

export const FALLBACK_DICT_SIZE = COMPILED_ENTRIES.length;
