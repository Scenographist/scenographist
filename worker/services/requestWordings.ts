/**
 * Everyday English for the rules in `requestGrammar` (#553, #554).
 *
 * Each rewrite only moves or replaces words of the request. It never decides that
 * something is an object: the grammar still needs an exact name, so a word nobody
 * expected ends up in the name or the number and the request is not read.
 */
const verbs = "add|bring|change|clad|cover|cut|decrease|deepen|double|drop|extend|face|finish|get|give|halve|have|hoist|increase|lift|lower|make|match|move|narrow|nudge|paint|place|position|pull|push|put|raise|reduce|rotate|set|shift|slide|spin|switch|take|trim|turn|widen";
const startsWithVerb = new RegExp(`^(?:${verbs})\\b`, "i");
/** Removed again and again from the start: "OK, could we please just …". */
const openings = [
  new RegExp(`^(?:ok(?:ay)?|right|hey|hi|hello|now|so|also|then|next|first|just|actually|please|kindly)[, ]+(?=(?:${verbs}|please|kindly|just|can|could|would|will|let|the|i|we)\\b)`, "i"),
  /^let(?:'s|\u2019s| us) /i, /^i(?:'d|\u2019d| would) like you to /i, /^i (?:want|need) you to /i,
];
const asking = /^(?:can|could|would|will) (?:you|we) /i;

const units = "(?:millimet(?:re|er)s?|centimet(?:re|er)s?|met(?:re|er)s?|mm|cm|m|feet|foot|ft|inch(?:es)?)";
const words: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, eighty: 80, ninety: 90 };
const word = Object.keys(words).join("|");
/** "Half a metre" and "two and a half metres" as digits, unless an object is named with such a word. */
function digits(text: string, names: string[]): string {
  if (names.some((name) => new RegExp(`(?:^|\\s)(?:${word.replace("a|an|", "")}|half)(?:\\s|$)`, "i").test(name))) return text;
  const count = (n: string) => String(words[n.toLowerCase()]);
  return text
    .replace(new RegExp(`(?<![\\p{L}\\d-])(${word}) and a half (?=${units}\\b)`, "giu"), (_, n) => `${count(n)}.5 `)
    .replace(new RegExp(`(?<![\\p{L}\\d-])(?:a|one) (${units}) and a half(?![\\p{L}])`, "giu"), "1.5 $1")
    .replace(new RegExp(`(?<![\\p{L}\\d-])half an? (?=${units}\\b)`, "giu"), "0.5 ")
    .replace(new RegExp(`(?<![\\p{L}\\d-])forty[ -]five (?=degrees?\\b)`, "giu"), "45 ")
    .replace(new RegExp(`(?<![\\p{L}\\d-])(${word}) (?=(?:${units}|degrees?)\\b)`, "giu"), (_, n) => `${count(n)} `)
    .replace(/(\d) ?centimet(?:re|er)s?\b/gi, "$1 cm").replace(/(\d) ?millimet(?:re|er)s?\b/gi, "$1 mm");
}

const wish = "(?:i|we)(?: want| need|(?:'d|\u2019d| would) like)";
const must = "(?:should|must|needs to|need to|has to|have to)";
const done: Record<string, string> = { moved: "move", shifted: "move", raised: "raise", lifted: "raise", lowered: "lower", widened: "widen", narrowed: "narrow", deepened: "deepen", turned: "turn", rotated: "rotate" };
const doneWords = Object.keys(done).join("|");
const adjective = "wide|deep|high|tall|wider|narrower|deeper|shallower|taller|higher";
const shade = "(?:(?:dark|light|bright|pale|matt|matte|satin|gloss|glossy) )*(?:black|white|grey|gray|red|blue|green|yellow|orange|purple|pink|brown|cream|crimson|gold|silver)";
const number = "(?=[-+.\\d])";
const re = (source: string) => new RegExp(source, "i");

/** "1 m upstage of the wall with a 1 m gap" already has its distance, so it stays as it was. */
const clearGap = (said: string, put: string, side: string, other: string, gap: string) =>
  new RegExp(`\\d ?${units}$`, "i").test(put) ? said : `${put} ${gap} ${side}${other} with a clear gap`;

const rewrites: [RegExp, string | ((...found: string[]) => string)][] = [
  // Said as a wish or a need.
  [re(`^${wish} (.+?) (?:to be )?(${doneWords}) (.+)$`), (_, name, how, rest) => `${done[how.toLowerCase()]} ${name} ${rest}`],
  [re(`^(.+?) ${must} be (${doneWords}) (.+)$`), (_, name, how, rest) => `${done[how.toLowerCase()]} ${name} ${rest}`],
  [re(`^(.+?) ${must} (?:move|go|come|shift) ${number}(.+)$`), "move $1 $2"],
  [re(`^(.+?)(?: is|'s|\u2019s| looks| feels)(?: a bit| a little| far| slightly| still| way)? too (?:wide|narrow|deep|shallow|tall|short|high|low|big|small)[ ,;.:\u2013\u2014-]+(?:so |please )?make it (.+)$`), "make $1 $2"],
  [re(`^(?:get|have) (.+ (?:${adjective}))$`), "make $1"],
  [re(`^${wish} (.+?) (?:to be )?(?:finished )?in ([\\p{L}-]+(?: [\\p{L}-]+){0,2})$`.replace(/\\p\{L\}/g, "a-z")), "finish $1 in $2"],
  // A size named as a noun.
  [re(`^(?:the )?(width|depth|height) (?:of|for|on) (.+?)(?: ${must} be| to| =|:) ?${number}(.+)$`), "set the $1 of $2 to $3"],
  [re(`^(?:trim|shave|cut|knock) ${number}(.+) (?:off|from) the (width|depth|height) of (.+)$`), "take $1 off the $2 of $3"],
  [re(`^(?:take|trim|shave|cut|knock) ${number}(.+?) off (.+?)(?:'s|\u2019s) (width|depth|height)$`), "take $1 off the $3 of $2"],
  [re(`^(?:trim|cut) (.+?) (?:down |back )?to ${number}(.+ (?:wide|deep|high|tall))$`), "make $1 $2"],
  [re(`\\b(?:another|a further|an extra|an additional) ${number}`), ""],
  [re(`^(?:bring|take|get|cut) the (width|depth|height) of (.+?) (?:up|down|back|in|out) to ${number}(.+)$`), "set the $1 of $2 to $3"],
  [re(`^(?:bring|take|get|cut) (.+?)(?:'s|\u2019s)? (width|depth|height) (?:up|down|back|in|out) to ${number}(.+)$`), "set the $2 of $1 to $3"],
  [re("^(double|halve|triple) (?!the (?:width|depth|height) of )(.+?)(?:'s|\u2019s)? (width|depth|height)$"), "$1 the $3 of $2"],
  [re("^make (.+?) (twice|half|three times) (?:its|the) (?:current |present |original )?(width|depth|height)$"), (_, name, times, size) => `make ${name} ${times} as ${{ width: "wide", depth: "deep", height: "high" }[size.toLowerCase()]}`],
  [re(`^give (.+?) (?:another |an extra )?${number}(.+?) (?:more |extra )?(?:of |in )?(?:extra )?(width|depth|height)$`), "add $2 to the $3 of $1"],
  [re(`^lose ${number}(.+?) (?:off|from) the (width|depth|height) of (.+)$`), "take $1 off the $2 of $3"],
  // Off the floor, which a verb of placing makes plain. "Make it higher" does not.
  [re(`^(?:move|hang|fly|shift|put|set|place|position|bring) (.+?) (?=(?:by )?[-+.\\d])(?:by )?(.+?) (higher|lower)(?: up| down)?$`), (_, name, by, way) => `${way.toLowerCase() === "lower" ? "lower" : "raise"} ${name} by ${by}`],
  [re(`^(.+?) ${must} (?:be|sit|stand|go|move) ${number}([^,]+?) (?:further|farther|more) (?:to )?(upstage|downstage|(?:stage|house) (?:left|right))$`), "move $1 $2 $3"],
  // Up and down. "Drop" without a distance could mean remove.
  [re("^(?:lift|hoist|elevate) (?:up )?(?=.*\\d)"), "raise "],
  [re("^drop (?=.*\\d)"), "lower "],
  [re(`^raise (.+?) up (?=(?:by )?[-+.\\d])`), "raise $1 "],
  [re(`^lower (.+?) down (?=(?:by )?[-+.\\d])`), "lower $1 "],
  // "Over" and "in width" add nothing to the distance and direction beside them.
  [re(`^((?:move|shift|slide|push|pull|bring|nudge) .+?) (?:over|across) (?=(?:by )?[-+.\\d]|(?:to )?(?:the )?(?:stage|house) )`), "$1 "],
  [re(`^(make|set) (.+?) ${number}(.+) in (width|depth|height)$`), "set the $4 of $2 to $3"],
  [re(`^set (.+?) at ${number}(.+ (?:wide|deep|high|tall))$`), "make $1 $2"],
  [re(`^(increase|extend|reduce|decrease|cut) (?!the (?:width|depth|height) of )(.+?)(?:'s|\u2019s)? (width|depth|height) (by|to) ${number}(.+)$`), "$1 the $3 of $2 $4 $5"],
  [re(`^add ${number}(.+?) to (?!the (?:width|depth|height) of )(.+?)(?:'s|\u2019s)? (width|depth|height)$`), "add $1 to the $3 of $2"],
  // "Downstage of the wall with a 1 m gap".
  [re(`^((?:put|place|set|move|position) .+?) ((?:(?:to )?(?:the )?(?:stage |house )?(?:left|right)|upstage|downstage) of |above |below )(.+?),? (?:with|leaving) an? (?:clear )?(?:gap|space) of ${number}([^,]+?)(?: between them)?$`), clearGap],
  [re(`^((?:put|place|set|move|position) .+?) ((?:(?:to )?(?:the )?(?:stage |house )?(?:left|right)|upstage|downstage) of |above |below )(.+?),? (?:with|leaving) an? ${number}([^,]+?) (?:clear )?(?:gap|space)(?: between them)?$`), clearGap],
  [re(",? measured (?=(?:edge to edge|cent(?:re|er) to cent(?:re|er)|between cent(?:re|er)s)$)"), ", "],
  // Turning.
  [re("^give (.+) a (quarter|half) turn(?: (clockwise|anticlockwise|counterclockwise))?$"), (_, name, part, way) => `rotate ${name} by ${part.toLowerCase() === "half" ? 180 : 90} degrees${way ? ` ${way}` : ""}`],
  [re("^(?:angle|swivel|pivot|swing) (?=.*(?:°|deg|clockwise))"), "turn "],
  [/\b(?:counter-clockwise|ccw)\b/i, "counterclockwise"], [/\banti-clockwise\b/i, "anticlockwise"], [/\bcw\b/i, "clockwise"],
  [re("^(?:turn|rotate|spin) (.+?) (?:by )?(?:a half|half a|a 180)[ -](?:degree )?turn$"), "rotate $1 by 180 degrees"],
  [re("^(?:turn|spin) (.+?) (?<!all the way )(?:around|round)$"), "rotate $1 by 180 degrees"],
  [re(`^(turn|rotate) (.+?) through ${number}`), "$1 $2 by "],
  // Finishes.
  [re("^use ([a-z-]+(?: [a-z-]+){0,2}) (?:for|on) (.+)$"), "finish $2 in $1"],
  [re("^(?:change|set) (.+?)(?:'s|\u2019s)? (?:material|finish) to (.+)$"), "finish $1 in $2"],
  [re(`^(.+?) ${must} be (?:painted|sprayed) (${shade})$`), "finish $1 in $2 paint"],
  [re("^switch the (material|finish) of "), "change the $1 of "],
  [re(`^(?:paint|spray) (.+?) (?:in )?(${shade})(?: paint)?$`), "finish $1 in $2 paint"],
  [re("^(?:clad|cover|wrap) (.+) (?:in|with) (.+)$"), "finish $1 in $2"],
  [re("^(?:change|switch) (?!the (?:material|finish) of )(.+) to (?!.*\\d)(?:be )?([a-z-]+(?: [a-z-]+){0,2})$"), "finish $1 in $2"],
];
/** The audience sits downstage. Not used when an object has one of these names. */
const sides: [RegExp, string][] = [
  [/ (?:closer to|nearer(?: to)?|towards?) the (?:audience|front of the stage)(?=$| (?:by )?[-+.\d])/i, " downstage"],
  [/ (?:(?:further )?away from the audience|towards? the back of the stage)(?=$| (?:by )?[-+.\d])/i, " upstage"],
  [/ (?:to |on )?the audience(?:'s|\u2019s) (left|right)(?=$| (?:by )?[-+.\d])/i, " house $1"],
  [/ (?:to |on )?the (?:performer|actor)s?(?:'s|\u2019s|'|\u2019) (left|right)(?=$| (?:by )?[-+.\d])/i, " stage $1"],
  [/ (?:further|farther|more) (?:to )?(?=(?:upstage|downstage|(?:stage|house) (?:left|right)|up|down)(?:$| ))/i, " "],
];
const travels = /^(?:move|shift|slide|push|pull|bring|nudge) /i;

const cues: Record<string, string> = { US: "upstage", DS: "downstage", SL: "stage left", SR: "stage right", HL: "house left", HR: "house right" };

/** The request in the wordings the grammar knows, or as it was. */
export function everyday(request: string, names: string[]): string {
  let text = request.trim().replace(/\s+/g, " ").replace(/,? (?:for me|if you can|if you could|if possible|cheers|ta)(?=[.!?]?$)/i, "");
  for (let before = ""; before !== text;) {
    before = text;
    for (const opening of openings) text = text.replace(opening, "");
    // Only after "can you" is a question mark part of a request.
    if (asking.test(text)) text = text.replace(asking, "").replace(/\?$/, "");
  }
  // Stage shorthand, in capitals and after a distance: "50 cm SL".
  text = text.replace(new RegExp(`(\\d ?${units}) (?:to )?(US|DS|SL|SR|HL|HR)(?=$|[.!?,])`, "g"), (_, far, cue) => `${far} ${cues[cue]}`);
  text = digits(text.replace(/[.!]$/, "").trim(), names);
  for (const [found, form] of rewrites) text = typeof form === "string" ? text.replace(found, form) : text.replace(found, form);
  // "Plinth width: 1.2 m". After a verb the grammar has its own forms.
  if (!startsWithVerb.test(text))
    text = text.replace(re(`^(.+?)(?:'s|\u2019s)? (width|depth|height)(?: ${must} be| to| =|:)? ${number}(.+)$`), "set the $2 of $1 to $3");
  if (travels.test(text) && !names.some((name) => /\b(?:audience|stage|performers?|actors?)$/i.test(name) && /audience|back of|front of|performer|actor/i.test(name)))
    for (const [found, form] of sides) text = text.replace(found, form);
  return text;
}
