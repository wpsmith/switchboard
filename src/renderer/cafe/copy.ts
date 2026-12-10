/** Over the canvas while the WebGL context is lost (5.12). */
export const BREAK = 'The café is taking a break…';

// Patron quirks and voices, verbatim from characters.js:214-244.
export const PATRON_QUIRKS = [
  'Orders the same thing every day, then reads the whole menu anyway.',
  'Carries a tote bag of library books, always one overdue.',
  'Brings their own mug, and a strong opinion about it.',
  'Sketches the other customers when they think nobody\'s looking.',
  'Talks to the plants. The plants are thriving.',
  'Training for a marathon, mostly by talking about it.',
  'Knows the Wi-Fi password by heart and shares it freely.',
  'Takes one sip, then forgets the cup until it\'s cold.',
  'Can\'t resist a crossword over someone\'s shoulder.',
  'Tips in exact change and a compliment.',
  'Learning a language one menu item at a time.',
  'Only ever sits facing the door.',
  'Hums along to the music, slightly behind the beat.',
  'Brings a board game and waits for someone to ask.',
  'Has a new hobby every week; this week, it\'s pottery.',
  'Writes thank-you notes on napkins.',
  'Reviews every pastry out loud, out of ten.',
  'Always mid-way through a very long podcast.',
];

// [voice, samples]: samples[0] opens any ask, [1] when blocked on you, [2] when something failed.
export const PATRON_VOICES: Array<[string, [string, string, string]]> = [
  ['Polite and brief; says thanks twice.', ['Could I borrow you a moment? Thanks. Thank you.', 'I can\'t go on without you, sorry. Thanks. Thank you.', 'Something\'s gone wrong, I think. Thanks. Thank you.']],
  ['Chatty; starts with "so, funny story".', ['So, funny story: I need you for a sec.', 'So, funny story: I\'m stuck until you weigh in.', 'So, funny story: something just broke.']],
  ['Careful; one question, then another.', ['Can I ask you something? And maybe one more after?', 'Am I waiting on you? And what should I do meanwhile?', 'Did that just fail? And should I try again?']],
  ['Cheerful and quick, lots of exclamation marks.', ['Quick one for you!', 'Stuck! Need you!', 'Oops! Something broke!']],
  ['Calm and measured, like a weather report.', ['A small question is moving in, and it needs you.', 'Things are holding steady until you weigh in.', 'A brief failure, clearing once you\'ve had a look.']],
  ['Dry and kind, with a small joke at the end.', ['Need you for a minute. I\'ll be quicker than the coffee.', 'I\'m stuck. Not in a deep way. Just stuck.', 'Something broke. It wasn\'t me. Probably.']],
  ['Earnest; explains why before what.', ['So I can keep going, I need your answer on one thing.', 'I can\'t go further without you, so here\'s where I\'ve stopped.', 'Because something failed, I\'d like you to see it before I retry.']],
  ['Breezy; one line and done.', ['Got a sec?', 'Stuck, need you.', 'That broke. Look?']],
];
