const CHOICES = 4;
const NEAREST_DISTRACTORS = 8;
const PASSAGE_WORDS = 30;
const MIN_ACCURACY = 0.9;
const FALLBACK_SECONDS = 60;
const COMMON_WORDS = (
  'the of and to in is you that it he was for on are as with his they at be this have from or one had by word ' +
  'but not what all were we when your can said there use an each which she do how their if will up other about out ' +
  'many then them these so some her would make like him into time has look two more write go see number no way could ' +
  'people my than first water been call who oil its now find long down day did get come made may part over new sound ' +
  'take only little work know place year live me back give most very after thing our just name good sentence man think ' +
  'say great where help through much before line right too mean old any same tell boy follow came want show also around ' +
  'form three small set put end does another well large must big even such because turn here why ask went men read need ' +
  'land different home us move try kind hand picture again change off play spell air away animal house point page letter ' +
  'mother answer found study still learn should world high every near add food between own below country plant last school'
).split(' ');

function shuffled(items, random = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function answerKey(text) {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function distinctAnswers(cards) {
  return new Set(cards.map((card) => answerKey(card.back))).size;
}

function canQuiz(cards) {
  return Array.isArray(cards) && distinctAnswers(cards) >= 2;
}

// Wrong choices come from other cards' answers, nearest in length to the right
// one, so the answer can't be spotted by its length alone.
function buildQuestion(cards, card, random = Math.random) {
  const seen = new Set([answerKey(card.back)]);
  const others = [];
  for (const other of shuffled(cards, random)) {
    const key = answerKey(other.back);
    if (seen.has(key)) continue;
    seen.add(key);
    others.push(other.back);
  }
  const gap = (text) => Math.abs(text.length - card.back.length);
  others.sort((a, b) => gap(a) - gap(b));
  const distractors = shuffled(others.slice(0, NEAREST_DISTRACTORS), random).slice(0, CHOICES - 1);
  const choices = shuffled([card.back, ...distractors], random);
  return { prompt: card.front, choices, answer: choices.indexOf(card.back) };
}

function makePassage(random = Math.random, count = PASSAGE_WORDS) {
  return Array.from({ length: count }, () => COMMON_WORDS[Math.floor(random() * COMMON_WORDS.length)]);
}

// Counts only correctly typed words, each with the space after it, at five
// characters per word.
function scoreTyping(words, typed, ms) {
  const right = typed.filter((word, i) => word === words[i]);
  const chars = right.reduce((sum, word) => sum + word.length + 1, 0);
  return {
    wpm: ms > 0 ? Math.round(chars / 5 / (ms / 60_000)) : 0,
    accuracy: right.length / words.length,
  };
}

function typingPassed(score, wpm) {
  return score.wpm >= wpm && score.accuracy >= MIN_ACCURACY;
}
