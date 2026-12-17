const adjectives = 'Bouncy Brave Bubbling Buttered Cheeky Chilly Cozy Crispy Curious Dainty Dapper Daring Dreamy Fizzy Fluffy Fuzzy Gentle Giggly Glowing Golden Happy Hasty Jolly Jumping Kind Lucky Merry Mighty Mini Mellow Misty Nimble Nifty Peppy Plucky Polite Posh Proud Puffy Quiet Quirky Rosy Salty Shiny Silly Sleepy Sneaky Snug Soggy Sparkly Spicy Spry Squishy Sunny Swift Toasty Tiny Tired Wiggly Wild Witty Wobbly Zesty Zoomy'.split(' ');
const friends = 'Alpaca Artichoke Badger Bean Beet Bunny Cabbage Capybara Carrot Cat Chick Chinchilla Chive Crab Cucumber Duck Ferret Fox Frog Gecko Goat Goose Hamster Hare Hedgehog Hippo Kiwi Koala Leek Lemur Lettuce Llama Lynx Moose Mouse Mushroom Octopus Okra Onion Otter Owl Panda Parsnip Pea Peanut Penguin Pepper Pika Potato Puffin Pumpkin Quokka Rabbit Radish Raccoon Seal Sloth Snail Sprout Squash Toad Turnip Turtle Walrus Wombat Yak Zucchini'.split(' ');
const pick = list => list[crypto.getRandomValues(new Uint32Array(1))[0] % list.length];
export function roll(previous='') {
  let name;
  do {name = pick(adjectives)+' '+pick(friends)} while(name===previous);
  return name;
}
export function distinct(name,others) {
  const used = new Set(others.map(n=>n.normalize('NFKC').toLowerCase()));
  let next=name;
  for(let i=0;used.has(next.normalize('NFKC').toLowerCase());i++) {
    const prefix=pick(adjectives)+(i>3?String(crypto.getRandomValues(new Uint16Array(1))[0]):'')+' ';
    next=prefix+name.slice(0,30-prefix.length).replace(/[\ud800-\udbff]$/,'').trimEnd();
  }
  return next;
}
