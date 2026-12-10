// #1322: the SIN mask. A SIN is hidden however it is written: 3-3-3 with any separator, one digit per box (the way
// CRA forms print it), full-width or other Unicode digits, or odd groupings such as 5-4 or 3-2-3.
//
// The rule, in order:
// 1. Each character is normalised on its own (NFKC), so full-width, circled or superscript digits count as digits.
//    Any Unicode decimal digit counts. Joining and accent marks and invisible format characters are skipped.
//    #1341: any Unicode space (no-break, narrow, thin, ideographic, a Hangul or Braille blank) is a space, any Unicode
//    dash is a dash, and a character written out as an HTML entity ("&nbsp;", "&#160;"), %-encoded ("%20", "%2D",
//    "%C2%A0") or as an escape ("\u00a0") counts as that character. A run of spaces, tabs and new lines, or of dashes,
//    is one sign. #1350 review: every step runs on the text as written too, and what either reading hides is hidden,
//    so "%", "&#", "\x" or "\u" right before digits never swallows a SIN's own digits.
// 2. Digits that touch form a run. Two runs belong to one group when 1 to 3 characters separate them and none of
//    those is a letter or a currency sign (so "$" starts a new group, and "line 15000" never joins a number before).
// 3. An amount written the money way (thousands commas, "81,640" or "1,234,567.89", or cents, "84210.00") is a group
//    of its own: it never joins the numbers around it. It is hidden only if it is nine digits with no cents
//    ("123,456,789", as before).
// 4. Any other group of exactly 9 digits is hidden. A longer group hides each stretch of whole runs that adds up to
//    exactly 9 digits.
// 5. As before, three groups of 3 digits split by up to 3 spaces, dots, commas, underscores, slashes or dashes are
//    always hidden. #1341: so are three groups of 3 split by any other 1 to 3 signs but a letter or a currency sign, or
//    by one letter with up to 2 signs on each side ("123 x 456 x 789" shape), outside a record id.
// 6. #1341: a run of 11 or more digits that touch is hidden whole: it may be a SIN glued onto a year or other digits,
//    and hiding only 9 of them would leave the rest beside the mask. Ten digits (a phone number) and "1" with a
//    North American phone number stay; so do (#1350 review) up to 15 digits right after "+" or after "+", a 1 to 3
//    digit country code and a space (an international number), and a 12 or 14 digit time stamp (YYYYMMDDhhmm[ss]).
//    #1350 review: any three runs in a row of 5 or more, 3, 3 or of 3, 3, 5 or more are hidden whole too (digits glued
//    onto the first or last group of a spaced SIN), whatever short numbers sit before or after them. A number value (maskDeep) keeps the nine-digit
//    check only, so a time stamp in milliseconds stays a number.
// 7. #1352: a time stamp the way the app writes one (toISOString: "2025-12-09T14:30:15.123Z") keeps its digits, though
//    hours, minutes, seconds and milliseconds add up to 9. Only that exact shape counts: a 19xx or 20xx date that
//    exists, a capital T, a time of day (hour 00 to 23), a fraction of exactly 3 digits or none, then a capital Z, with
//    no letter or digit touching either end. A stamp with an offset (+05:30) gets no such pass. When a stretch to hide
//    reaches into the stamp from outside (digits right before its date, in the same group), the stamp gets no pass at
//    all: that stretch and the stamp's time are both hidden, so digits beside a stamp never pair with digits in it.
// A record id inside the text (8-4-4-4-12 hex) gets the plain step 5 only, as before #1322; a string that is wholly an
// id is never masked (maskDeep). A street address gets steps 5 and 6 only (#1328, widened in #1330), in three shapes, each
// with a street word (Ave, St, Dr, Rd, Blvd, Way, Cres, Crt, Pl, Lane, Trail, Gate, Close, Hwy, Pkwy, Terrace, Cir,
// Grove, Heights, Landing, Gardens, Common, Point, Bay, Mews, Link, Green, Row, Sq and their long forms) as a whole word:
// - numbered: [unit] house 3-5 digits, street number 1-3, the street word, then a quadrant ("1203-10234 89 Ave NW"), or
//   "#", "Unit", "Apt" or "Suite" before the numbers ("#203 4567 89 Dr."), or the address's end when the digits add up
//   to more than 9 ("1203-13688 100 Ave");
// - named: [unit] house 3-5 digits, 1 to 3 capitalised words, the street word, then a quadrant, a unit sign before, or
//   the address's end ("1501-10035 Jasper Ave NW", "Unit 1501, 10035 Saskatchewan Dr NW");
// - French: [unit] house, then rue, ch, chemin, boul, boulevard, av or avenue and a capitalised name.
// "SIN", "SIN #", "SIN:", "NAS" or "S.I.N." right before the numbers is a label, never an address, whatever follows.
// A hidden stretch becomes ***-***-***. Text outside it is returned unchanged.
//
// Not hidden, on purpose: a phone number (3-3-4, 10 digits, also "1" and 10 digits), amounts, years in a list, dates,
// counts, line codes beside an amount, street addresses of the shape above, toISOString time stamps (step 7).
//
// Not hidden, known gaps (a SIN written these ways still gets through, unless it is also a plain 3-3-3):
// - an odd grouping whose last part reads as an amount: a 4-5 SIN with a thousands comma in its tail ("1234 56,789"
//   shape) or with cents on the tail ("1234 56789.00" shape);
// - boxes or groups split by more than 3 signs other than spaces ("0 .. 4 .. 6 ...", "123 .. 456 .. 789");
// - "$" or "€" between the groups, a letter between groups other than 3-3-3, or two letters or more;
// - one digit glued onto a SIN (10 digits, read as a phone number), or "1" glued before one when the 11 digits read
//   as a North American phone number;
// - a SIN inside something shaped like a record id (8-4-4-4-12 hex), when not 3-3-3;
// - a SIN written in one of the address shapes above: in three parts ("123 4567 89" shape) with a street word and a
//   quadrant after it, or a unit sign (not a SIN label) before it; or in two parts of 4 and 5 digits ("1234-56789"
//   shape) followed by a capitalised name and a street word ("Jasper Ave NW"), or by "rue" and a name;
// - (#1350 review) HTML tags between the groups ("<b>123</b> <b>456</b> ..."), letters read for digits ("O" for 0,
//   "l" for 1, as OCR does), and encodings mixed or nested across schemes ("%26nbsp%3B", "\u0026nbsp;");
// - one digit glued onto a spaced SIN (3-3-4 or 4-3-3, 10 digits: a phone number), and a SIN glued after "+" (read
//   as an international phone number);
// - a number value (maskDeep) of 11 digits or more, such as a year glued onto a SIN sent as a JSON number: only the
//   nine-digit check applies to numbers;
// - two digits glued on each side of a spaced SIN (runs of 5, 3, 5);
// - "+" in front of a SIN glued onto a year (read as an international phone number);
// - a valid 12 or 14 digit date-time stamp (YYYYMMDDhhmm[ss]) that holds a SIN;
// - (#1352) all or most of a SIN written as hh:mm:ss.fff inside a full stamp of the step 7 shape ("2025-12-09T"
//   before it, "Z" after it), when its digits read as a time: hours 00 to 23, minutes and seconds 00 to 59 (also 8 of
//   its 9 digits in the time, the ninth elsewhere and not joined to the stamp).
//
// Over-hidden, on the safe side, and kept as test fixtures: a line code or year right beside a plain number when the
// two add up to 9 digits ("NOA 2025: 15000 61,480" hides "2025: 15000"; "2025-04-30 15000" hides "04-30 15000"), a
// list of small numbers that adds up to 9 digits, a French-style amount with spaces ("1 234 567,89"), a French phone
// number ("+33 1 23 45 67 89"), a US social security number ("Policy 123-45-6789"), and (#1341) any run of 11 or more
// digits (a card or account number written with no spaces, a Chinese mobile number of 11 digits written with no
// spaces), three 3-digit numbers with one letter between them, and (#1352) a time stamp with milliseconds that is
// not the step 7 shape: one with an offset ("2025-12-09T14:30:15.123+05:30"), no Z ("2025-12-09T14:30:15.123"), a
// space for the T, a time alone ("14:30:15.123"), a Z stamp whose fraction is 5 or 7 digits or more (minutes,
// seconds and 5 digits, or seconds and 7, add up to 9; 9 fraction digits are exactly a SIN), a stamp with a number
// right before its date ("1 2025-12-09T14:30:15.123Z"), or (#1357) one with two 3-digit numbers right after its Z
// ("2025-12-09T14:30:15.123Z 456 789": the fraction and the two numbers are a 3-3-3 with a letter between). These lose
// their time part.
// #1363 (kept on purpose): a five-digit line code typed right before a year ("line 15000 2024") is hidden whole, as a
// 5-4 SIN. It is not let through: this file cannot know the line book (the page frame runs this function's source
// alone), and a real SIN whose first five digits are a line code and last four a year has the same shape, so no rule
// here could pass the one without the other. client_values gives the SIN note for it, reads no line or year from it
// and lists every value, as for an ask with no line words; "line 15000 for 2024" (a word between) is read as asked.
export const SIN_MASK_TEXT = '***-***-***';

// Self-contained on purpose: the page frame runs this same function's source (ui/frame/render.ts), so it uses no
// outside names. Node strips its type notes, so its source is plain JavaScript.
export const maskSin: (text: string, threeThreesOnly?: boolean) => string = function maskSin(text, threeThreesOnly) {
  var MASK = '***-***-***';
  var DIGIT = /^\p{Nd}$/u;
  var SKIPPED = /^[\p{M}\p{Cf}]$/u;
  var LETTER = /^\p{L}$/u;
  var CURRENCY = /^\p{Sc}$/u;
  // #1341: Hangul and Braille blank fillers look like a space but are letters or symbols to Unicode
  var SPACE = /^[\s\u115f\u1160\u2800\u3164\uffa0]$/u;
  // #1341: any dash Unicode has (\p{Pd}: hyphens, en and em dashes, the two-em dash, the wave dash, ...) and minus
  var DASH = /^[\p{Pd}\u2212]$/u;
  var ASCII_LETTER = /^[A-Za-z]$/;
  var isDigit = function (ch: string) { return ch >= '0' && ch <= '9'; };
  // Each character as one plain sign: a digit, 'a' for a letter, '$' for a currency sign, ' ' for a space, the
  // character itself for other plain punctuation, '~' for any other separator. Where each came from is kept.
  var classOf = function (part: string) {
    if (part.charCodeAt(0) < 128) {
      if (isDigit(part)) return part;
      if (ASCII_LETTER.test(part)) return 'a';
      if (SPACE.test(part)) return ' ';
      return part;
    }
    if (DIGIT.test(part)) return '0';
    if (SKIPPED.test(part)) return '';
    if (SPACE.test(part)) return ' ';
    if (LETTER.test(part)) return 'a';
    if (CURRENCY.test(part)) return '$';
    if (DASH.test(part)) return '-';
    return '~';
  };
  // #1341: a character written out as an HTML entity ("&nbsp;", "&#160;", "&#x2D;", also "&amp;nbsp;"), %-encoded
  // ("%20", "%2D", "%C2%A0", also "%2520") or as an escape ("\u00a0", "\x20") counts as that character, so its own
  // letters and digits never break up or join the numbers around it.
  var ENTITY_NAMES: Record<string, string> = {
    nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', numsp: '\u2007', puncsp: '\u2008', thinsp: '\u2009', hairsp: '\u200a',
    MediumSpace: '\u205f', ZeroWidthSpace: '\u200b', NoBreak: '\u2060', zwnj: '\u200c', zwj: '\u200d', shy: '\u00ad',
    Tab: '\t', NewLine: '\n', ndash: '\u2013', mdash: '\u2014', minus: '\u2212', hyphen: '\u2010', dash: '\u2010',
    horbar: '\u2015', period: '.', comma: ',', sol: '/', bsol: '\\', lowbar: '_', colon: ':', semi: ';', verbar: '|',
    vert: '|', ast: '*', midast: '*', middot: '\u00b7', centerdot: '\u00b7', bull: '\u2022', bullet: '\u2022',
    plus: '+', equals: '=', num: '#', excl: '!', quest: '?', lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lbrack: '[',
    rbrack: ']', lcub: '{', rcub: '}', times: '\u00d7', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', tilde: '~',
  };
  var namedOf = function (name: string) { return Object.prototype.hasOwnProperty.call(ENTITY_NAMES, name) ? ENTITY_NAMES[name] : undefined; };
  var ENTITY = /&(?:amp;)*(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,16}))(;?)/y;
  var PERCENT = /(?:%(?:25)*[0-9A-Fa-f]{2})+/y;
  var ESCAPE = /\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))/y;
  var fromCode = function (code: number) { return code > 0x10ffff ? '' : String.fromCodePoint(code); };
  // [the character(s) it stands for, how long it is in the text], or null when nothing encoded starts here
  var decodedAt = function (index: number, first: string): [string, number] | null {
    var match;
    if (first === '&') {
      ENTITY.lastIndex = index;
      match = ENTITY.exec(text);
      if (match === null) return null;
      if (match[1] !== undefined) return [fromCode(Number(match[1])), match[0].length];
      if (match[2] !== undefined) return [fromCode(parseInt(match[2], 16)), match[0].length];
      // a name, as written or in small letters, with or without its ";" ("&nbsp;", "&NBSP;", "&nbsp")
      var known = namedOf(match[3]);
      if (known === undefined) known = namedOf(match[3].toLowerCase());
      if (known !== undefined) return [known, match[0].length];
      return null;
    }
    if (first === '%') {
      PERCENT.lastIndex = index;
      match = PERCENT.exec(text);
      if (match === null) return null;
      var bytes = match[0].replace(/%(?:25)*/g, '%');
      try {
        return [decodeURIComponent(bytes), match[0].length];
      } catch (error) {
        // not UTF-8: each byte on its own ("%A0" is a no-break space)
        return [bytes.split('%').slice(1).map(function (hex) { return String.fromCharCode(parseInt(hex, 16)); }).join(''), match[0].length];
      }
    }
    if (first === '\\') {
      ESCAPE.lastIndex = index;
      match = ESCAPE.exec(text);
      if (match === null) return null;
      return [fromCode(parseInt(match[1] !== undefined ? match[1] : match[2] !== undefined ? match[2] : match[3], 16)), match[0].length];
    }
    return null;
  };
  // #1350 review: every step runs twice, once reading encoded characters and once taking the text as written, and
  // whatever either run hides is hidden. "%", "&#", "\x" or "\u" right before digits would otherwise take the SIN's
  // own digits as a character code and leave the rest showing; decoding never hides less than the text as written.
  var spansFor = function (decode: boolean): number[][] {
    var scan = '';
    // the same signs with any non-ASCII digit as '~': step 5 reads plain digits only, as before #1322 (so a Unicode digit
    // glued on never stops a plain 3-3-3 from being hidden)
    var plainScan = '';
    var from: number[] = [];
    var to: number[] = [];
    var chars = Array.from(text);
    var at = 0;
    for (var c = 0; c < chars.length; c += 1) {
      var ch = chars[c];
      var next = at + ch.length;
      var encoded = decode && (ch === '&' || ch === '%' || ch === '\\') ? decodedAt(at, ch) : null;
      var plain = ch.charCodeAt(0) < 128 && encoded === null;
      if (encoded !== null) {
        next = at + encoded[1];
        // skip the characters the encoded one took up (each is one UTF-16 unit: all ASCII)
        c += encoded[1] - 1;
      }
      var source = encoded !== null ? encoded[0] : ch;
      var parts = plain ? [ch] : Array.from(Array.from(source).map(function (one) { return one.normalize('NFKC'); }).join(''));
      for (var p = 0; p < parts.length; p += 1) {
        var sign = classOf(parts[p]);
        if (sign === '') continue;
        // #1341: a run of spaces (any kind, tabs and new lines too) or of dashes is one separator, however long
        if ((sign === ' ' || sign === '-') && scan.length > 0 && scan[scan.length - 1] === sign) {
          to[to.length - 1] = next;
          continue;
        }
        scan += sign;
        // any digit written in a non-ASCII form (Arabic-Indic, full-width, math-bold, or encoded) is not plain, even when
        // NFKC turns it into a plain digit (#1335 review)
        plainScan += isDigit(sign) && !plain ? '~' : sign;
        from.push(at);
        to.push(next);
      }
      at = next;
    }

    // Runs of touching digits, as [start, end) in scan.
    var runs: number[][] = [];
    for (var i = 0; i < scan.length;) {
      if (!isDigit(scan[i])) {
        i += 1;
        continue;
      }
      var runStart = i;
      while (i < scan.length && isDigit(scan[i])) i += 1;
      runs.push([runStart, i]);
    }
    if (runs.length === 0) return [];

    // Amounts written the money way: each run inside one is marked with that amount's number.
    var amountOf: number[] = runs.map(function () { return -1; });
    var withCents: boolean[] = [];
    var AMOUNT = /(?<![0-9.,])(?:[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?|[0-9]+\.[0-9]{1,2})(?![0-9]|[.,][0-9])/g;
    var found;
    // Runs and matches both go left to right, so one pass marks them.
    var r = 0;
    while ((found = AMOUNT.exec(scan)) !== null) {
      var amountStart = found.index;
      var amountEnd = amountStart + found[0].length;
      while (r < runs.length && runs[r][0] < amountStart) r += 1;
      for (; r < runs.length && runs[r][1] <= amountEnd; r += 1) amountOf[r] = withCents.length;
      withCents.push(found[0].indexOf('.') !== -1);
    }

    // A record id inside the text (8-4-4-4-12 hex) keeps the old 3-3-3 check only (step 5): its hex digits would
    // often add up to 9 and break the id the chat reads back.
    var inId: boolean[] = runs.map(function () { return false; });
    var ID = /(?<![0-9A-Za-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/gi;
    var q = 0;
    while ((found = ID.exec(text)) !== null) {
      var idStart = found.index;
      var idEnd = idStart + found[0].length;
      while (q < runs.length && from[runs[q][0]] < idStart) q += 1;
      for (; q < runs.length && to[runs[q][1] - 1] <= idEnd; q += 1) inId[q] = true;
    }

    var hidden: number[][] = [];
    var joined = function (left: number, right: number) {
      if (inId[left] || inId[right]) return false;
      if (amountOf[left] !== -1 || amountOf[right] !== -1) return amountOf[left] === amountOf[right];
      var gap = scan.slice(runs[left][1], runs[right][0]);
      return gap.length <= 3 && !/[a$]/.test(gap);
    };
    var size = function (run: number) { return runs[run][1] - runs[run][0]; };
    // #1328 review, widened in #1330: a street address keeps its numbers (step 5 still applies). Three shapes:
    // - numbered: [unit 1-5 digits] house 3-5, street number 1-3, then a street word. It counts with a quadrant after
    //   it ("1203-10234 89 Ave NW"), with "#", "Unit", "Apt" or "Suite" before the numbers ("#203 4567 89 Dr."), or,
    //   when the digits add up to more than 9, with the end of the address after it ("1203-13688 100 Ave", then a comma,
    //   a full stop or the end). Ave, Avenue, St and Street after a unit sign count as before, whatever follows.
    // - named: [unit 1-5 digits] house 3-5, then 1 to 3 capitalised words and a street word, with a quadrant, a unit
    //   sign or the end of the address ("1501-10035 Jasper Ave NW", "Unit 1501, 10035 Saskatchewan Dr NW").
    // - French: [unit] house, then rue, ch, chemin, boul, boulevard, av or avenue and a capitalised name
    //   ("1501-10035 rue Saint-Denis"). A comma between the number and the word does not count.
    // A street word is a whole word: "Status", "Steve", "Still", "Drive-in" or "Wayne" are not streets. "SIN", "SIN #",
    // "SIN:", "SIN no", "NAS" or "S.I.N." right before the numbers is a SIN's label: never an address, checked first.
    var WORDS = 'ave|avenue|st|street|dr|drive|rd|road|blvd|boulevard|way|cres|crescent|crt|court|pl|place|lane|trail|trl|gate|close|hwy|pkwy|terrace|cir|circle|grove|heights|landing|gardens|common|point|bay|mews|link|green|row|sq';
    var WHOLE = '(?![\\p{L}\\p{N}\\-])';
    var QUAD = '(\\.?,? (?:nw|ne|sw|se)' + WHOLE + ')?';
    var NUMBERED = new RegExp('^ ?(' + WORDS + ')' + WHOLE + QUAD, 'iu');
    var NAMED = new RegExp('^ ((?:[nsew]\\.? )?(?:[\\p{L}][\\p{L}\'’.\\-]{0,19} ){1,3})(' + WORDS + ')' + WHOLE + QUAD, 'iu');
    var CAPITALISED = /^(?:[NSEW]\.? )?(?:\p{Lu}[\p{L}'’.\-]* )+$/u;
    var FRENCH = /^ (?:[Rr]ue|[Cc]h|[Cc]hemin|[Bb]oul|[Bb]oulevard|[Aa]v|[Aa]venue)\.? (?:(?:de la|de|du|des|la|le|les) |[dl]['’])*(?!(?:NW|NE|SW|SE)(?![\p{L}\p{N}]))\p{Lu}/u;
    var ENDS = /^\.?(?:[,;)\n]|$)/;
    var PLAIN = /^(?:ave|avenue|st|street)$/i;
    var UNIT_BEFORE = /(?:#|(?:^|[^\p{L}])(?:unit|apt|suite)\.? ?)$/iu;
    var SIN_LABEL = /(?:^|[^\p{L}])(?:sin|nas|s\.i\.n)\.?\s*(?:#|no\.?|num(?:ber)?)?\s*[:#]?\s*$/iu;
    var isAddress = function (first: number, last: number, total: number) {
      var count = last - first + 1;
      if (count < 2 || count > 3 || size(first) > 5) return false;
      var start = from[runs[first][0]];
      var pre = text.slice(Math.max(0, start - 12), start);
      if (SIN_LABEL.test(pre)) return false;
      var unit = UNIT_BEFORE.test(pre);
      var end = to[runs[last][1] - 1];
      // long enough for three name words and a street word; every pattern below stops well before its end
      var after = text.slice(end, end + 96);
      if (size(last) <= 3 && size(last - 1) >= 3 && size(last - 1) <= 5) {
        var numbered = NUMBERED.exec(after);
        if (numbered !== null) {
          if (numbered[2] !== undefined) return true;
          if (unit && PLAIN.test(numbered[1])) return true;
          if ((unit || total > 9) && ENDS.test(after.slice(numbered[0].length))) return true;
        }
      }
      if (count === 2 && size(last) >= 3 && size(last) <= 5) {
        var named = NAMED.exec(after);
        if (named !== null && CAPITALISED.test(named[1])
          && (named[3] !== undefined || unit || ENDS.test(after.slice(named[0].length)))) return true;
        if (FRENCH.test(after)) return true;
      }
      return false;
    };
    for (var first = 0; first < runs.length;) {
      var last = first;
      while (last + 1 < runs.length && joined(last, last + 1)) last += 1;
      var total = 0;
      for (var k = first; k <= last; k += 1) total += size(k);
      if (threeThreesOnly === true || inId[first] || isAddress(first, last, total)) {
        // checked by steps 5 and 6 only
      } else if (amountOf[first] !== -1) {
        if (total === 9 && !withCents[amountOf[first]]) hidden.push([runs[first][0], runs[last][1]]);
      } else if (total === 9) {
        hidden.push([runs[first][0], runs[last][1]]);
      } else if (total > 9) {
        for (var a = first; a <= last; a += 1) {
          var sum = 0;
          for (var b = a; b <= last && sum < 9; b += 1) {
            sum += size(b);
            if (sum === 9) hidden.push([runs[a][0], runs[b][1]]);
          }
        }
      }
      first = last + 1;
    }
    // #1350 review: digits glued onto the first or last group of a SIN written in 3-3-3 ("2025123 456 789" or
    // "123 456 78925" shape) leave no stretch of exactly 9. Inside any group, every three runs in a row that read 5 or
    // more, 3, 3 or 3, 3, 5 or more (11 digits or more) are hidden, so a short number before or after ("T1 ", "p. 2 ",
    // "Line 1 ", another year) does not stop it. A phone number (3, 3, 4) and two in a row (3, 3, 4, 3, 3, 4) stay.
    for (var g1 = 0; g1 < runs.length;) {
      var g2 = g1;
      while (g2 + 1 < runs.length && joined(g2, g2 + 1)) g2 += 1;
      if (!inId[g1] && amountOf[g1] === -1) {
        for (var t3 = g1; t3 + 2 <= g2; t3 += 1) {
          if ((size(t3) >= 5 && size(t3 + 1) === 3 && size(t3 + 2) === 3) || (size(t3) === 3 && size(t3 + 1) === 3 && size(t3 + 2) >= 5)) {
            hidden.push([runs[t3][0], runs[t3 + 2][1]]);
          }
        }
      }
      g1 = g2 + 1;
    }
    // The separators are the ones main allowed before #1322 (spaces, . , _ / and dashes), so record ids inside text
    // are hit exactly as often as before: a quote or a colon between groups does not count here.
    var THREE_THREES = /(?<![0-9])[0-9]{3}(?:[ .,_\/\-]{0,3}[0-9]{3}){2}(?![0-9])/g;
    while ((found = THREE_THREES.exec(scan)) !== null) hidden.push([found.index, found.index + found[0].length]);
    if (plainScan !== scan) {
      THREE_THREES.lastIndex = 0;
      while ((found = THREE_THREES.exec(plainScan)) !== null) hidden.push([found.index, found.index + found[0].length]);
    }
    // #1341: three groups of 3 digits split by any other separator of 1 to 3 signs (a colon, a middle dot, a pipe, a
    // star, ...), or by one letter with up to 2 separators on each side ("123 x 456 x 789" shape), are hidden too, in
    // an address field as well. Not inside a record id, whose hex letters sit between its digits. A run of spaces counts
    // as one sign, so four spaces or two tabs between the groups count too.
    var WIDE_THREES = /(?<![0-9])[0-9]{3}(?:(?:[^0-9a$]{0,3}|[^0-9a$]{0,2}a[^0-9a$]{0,2})[0-9]{3}){2}(?![0-9])/g;
    var r2 = 0;
    while ((found = WIDE_THREES.exec(scan)) !== null) {
      var wideEnd = found.index + found[0].length;
      while (r2 < runs.length && runs[r2][1] <= found.index) r2 += 1;
      var inside = false;
      for (var w = r2; w < runs.length && runs[w][0] < wideEnd; w += 1) if (inId[w]) inside = true;
      if (!inside) hidden.push([found.index, wideEnd]);
      // groups can overlap ("123 x 456 x 789 x 012"): look again from the second group
      WIDE_THREES.lastIndex = found.index + 1;
    }
    // #1341: a run of 11 or more digits that touch may be a SIN glued onto a year or other digits ("2025" then the SIN):
    // the whole run is hidden, so no part of it shows. Ten digits is a phone number and stays; so does "1" and a
    // ten-digit North American phone number, and a run inside a record id. #1350 review: so do an international phone
    // number of 15 digits at most right after "+" or after "+", a 1 to 3 digit country code and a space ("+44" and the
    // number, "+86 " and 11 digits), and a 12 or 14 digit time stamp (year, month, day, hour, minute, maybe seconds).
    var PHONE_ELEVEN = /^1[2-9][0-9]{2}[2-9][0-9]{6}$/;
    var STAMP = /^(?:19|20)[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])(?:[01][0-9]|2[0-3])[0-5][0-9](?:[0-5][0-9])?$/;
    for (var long = 0; long < runs.length; long += 1) {
      var longDigits = scan.slice(runs[long][0], runs[long][1]);
      if (size(long) < 11 || inId[long] || PHONE_ELEVEN.test(longDigits) || STAMP.test(longDigits)) continue;
      var before = runs[long][0];
      if (size(long) <= 15 && scan[before - 1] === '+') continue;
      if (long > 0 && scan[before - 1] === ' ' && runs[long - 1][1] === before - 1 && size(long - 1) <= 3
        && scan[runs[long - 1][0] - 1] === '+' && size(long - 1) + size(long) <= 15) continue;
      hidden.push([runs[long][0], runs[long][1]]);
    }
    return hidden.map(function (span) { return [from[span[0]], to[span[1] - 1]]; });
  };

  // #1352 (step 7): a stamp the way toISOString writes it keeps its digits. A stretch that lies wholly inside one stays
  // shown; a stretch that reaches past its ends is hidden as before. No offset and no other fraction length: those
  // let a 9-digit stretch through across the minutes, seconds, fraction and offset (#1353 review).
  var ISO_STAMP = /(?<![0-9A-Za-z])((?:19|20)[0-9]{2})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{3})?Z(?![0-9A-Za-z])/g;
  var stamps: number[][] = [];
  var stamp;
  while ((stamp = ISO_STAMP.exec(text)) !== null) {
    var year = Number(stamp[1]);
    var leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    var monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(stamp[2]) - 1];
    if (Number(stamp[3]) <= monthDays) stamps.push([stamp.index, stamp.index + stamp[0].length]);
  }
  var stretches = spansFor(true).concat(spansFor(false));
  // #1353 review: a stretch that reaches into a stamp from outside takes away that stamp's pass
  var trusted = stamps.filter(function (range) {
    return !stretches.some(function (span) { return span[0] < range[1] && span[1] > range[0] && (span[0] < range[0] || span[1] > range[1]); });
  });
  var outsideStamps = function (span: number[]) {
    for (var st = 0; st < trusted.length; st += 1) if (span[0] >= trusted[st][0] && span[1] <= trusted[st][1]) return false;
    return true;
  };

  // Back to where each stretch sits in the text, joined where they overlap.
  var spans = stretches.filter(outsideStamps)
    .sort(function (left, right) { return left[0] - right[0]; });
  if (spans.length === 0) return text;
  var out = '';
  var done = 0;
  var spanStart = spans[0][0];
  var spanEnd = spans[0][1];
  for (var s = 1; s <= spans.length; s += 1) {
    if (s < spans.length && spans[s][0] < spanEnd) {
      if (spans[s][1] > spanEnd) spanEnd = spans[s][1];
      continue;
    }
    out += text.slice(done, spanStart) + MASK;
    done = spanEnd;
    if (s < spans.length) {
      spanStart = spans[s][0];
      spanEnd = spans[s][1];
    }
  }
  return out + text.slice(done);
};

// #1330: the one "looks like a SIN" check for every page and tool (Check values, Edit, the client page, client_values,
// maskDeep's numbers): true exactly when the mask would hide part of the text, so a value refused or hidden as a SIN is
// one the chat would mask, and one the chat shows is never refused. An address, street, postal or city field gets
// steps 5 and 6 only (three groups of 3, a run of 11 digits or more), as client_values did before.
export const sinShaped = (text: string, options: { addressField?: boolean } = {}): boolean =>
  maskSin(text, options.addressField === true) !== text;

// A record id (standard UUID, 8-4-4-4-12 hex) passes as is: its digit runs are not a SIN, and a
// masked id would break the page's Open buttons. Only a string that is wholly a UUID is exempt.
export const UUID_PATTERN_SOURCE = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const UUID = new RegExp(UUID_PATTERN_SOURCE, 'i');

const maskText = (text: string): string => (UUID.test(text) ? text : maskSin(text));

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

export const maskDeep = (value: unknown): unknown => {
  if (typeof value === 'string') return maskText(value);
  // A SIN can arrive as a number too: if its digits look like a SIN, it leaves as the mask text. #1350 review: a number
  // keeps the nine-digit check only, never the 11-digit rule, so a time stamp in milliseconds stays a number.
  if (typeof value === 'number' || typeof value === 'bigint') {
    const digits = String(value);
    return sinShaped(digits) && !/[0-9]{11}/.test(digits) ? SIN_MASK_TEXT : value;
  }
  if (Array.isArray(value)) return value.map((item) => maskDeep(item));
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[maskText(key)] = maskDeep(item);
    }
    return result;
  }
  return value;
};
