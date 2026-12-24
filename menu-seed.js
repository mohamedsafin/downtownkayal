// Menu taken from the Down Town Kayalpattinam printed menus (Dec 2026). Prices include GST.
// variants: [label, price] — a single unlabeled variant means one fixed price.
const one = (price) => [['', price]];

// Bump this when the printed menu changes: existing databases are re-seeded once.
export const MENU_VERSION = '2026-12-22';

export const categories = [
  { id: 'fries', name: 'Fries & Popcorn', icon: '🍟', theme: 'food' },
  { id: 'burger', name: 'Burgers', icon: '🍔', theme: 'food' },
  { id: 'chicken', name: 'Fried Chicken', icon: '🍗', theme: 'food' },
  { id: 'pizza', name: 'Pizza', icon: '🍕', theme: 'food' },
  { id: 'rolls', name: 'Rolls & Burritos', icon: '🌯', theme: 'food' },
  { id: 'sandwich', name: 'Sandwiches', icon: '🥪', theme: 'food' },
  { id: 'extras', name: 'Extra Sauce & Seasonings', icon: '🧀', theme: 'food' },
  { id: 'sundae', name: 'Ice Cream Sundaes', icon: '🍦', theme: 'dessert' },
  { id: 'nutella', name: 'Nutella Special', icon: '🍫', theme: 'dessert' },
  { id: 'falooda', name: 'Falooda & Fruit Salad', icon: '🍧', theme: 'dessert' },
  { id: 'icecream', name: 'Ice Creams', icon: '🍨', theme: 'dessert' },
  { id: 'tropical', name: 'Tropical Ice Creams', icon: '🥥', theme: 'dessert' },
  { id: 'shakes', name: 'Thick Shakes', icon: '🥤', theme: 'dessert' },
  { id: 'tshakes', name: 'Tropical Thick Shakes', icon: '🥭', theme: 'dessert' },
  { id: 'mojito', name: 'Mojitos', icon: '🍹', theme: 'dessert' },
];

const pcs = (counts, prices) => counts.map((n, i) => [`${n} pc${n > 1 ? 's' : ''}`, prices[i]]);

// [category, name, veg, variants, tag?]
export const items = [
  ['fries', 'Fries Salted', 1, one(70)],
  ['fries', 'Chilli Cheese Fries', 1, one(90)],
  ['fries', 'Fries Peri Peri', 1, one(90)],
  ['fries', 'Loaded Fries Chicken', 0, one(140), 'Bestseller'],
  ['fries', 'Chicken Popcorn', 0, one(140)],
  ['fries', 'Chicken Mexican Loaded Fries', 0, one(170)],

  ['burger', 'Fried Chicken Burger', 0, one(130), 'Bestseller'],
  ['burger', 'Veg Burger', 1, one(110)],
  ['burger', 'Nashville Burger', 0, one(150), 'Spicy'],

  ['chicken', 'Fried Chicken', 0, pcs([1, 2, 5], [130, 210, 460]), 'Signature'],
  ['chicken', 'Chicken Wings', 0, pcs([2, 4, 10], [100, 175, 400])],
  ['chicken', 'Peri Peri Chicken Strips', 0, pcs([3, 6, 12], [140, 250, 420])],
  ['chicken', 'Nashville Fried Chicken', 0, pcs([1, 2, 5], [145, 240, 540]), 'Spicy'],
  ['chicken', 'Nashville Chicken Wings', 0, pcs([2, 4, 10], [130, 235, 480])],
  ['chicken', 'Chicken Bucket (8 pcs)', 0, [['Fried Chicken', 575], ['Nashville', 655]], 'Share'],

  ['pizza', 'Chicken Pizza', 0, one(230)],
  ['pizza', 'Tandoori Paneer Pizza', 1, one(250)],

  ['rolls', 'Fried Chicken Roll', 0, one(130)],
  ['rolls', 'Veg Roll', 1, one(110)],

  ['sandwich', 'Chicken Sandwich', 0, one(110)],
  ['sandwich', 'Veg Sandwich', 1, one(110)],
  ['sandwich', 'Paneer Sandwich', 1, one(140)],

  ['extras', 'DT Signature Sauce', 1, one(20)],
  ['extras', 'Tandoori Mayo', 1, one(30)],
  ['extras', 'Extra Cheese', 1, one(10)],

  ['sundae', 'Oreo Beach', 1, one(110)],
  ['sundae', 'Fifty Fifty', 1, one(110)],
  ['sundae', 'Mango Punch', 1, one(110)],
  ['sundae', 'Mexican Brownie', 1, one(110)],
  ['sundae', 'Chocolate Fudge', 1, one(110)],
  ['sundae', 'Coffee Moca Fudge', 1, one(110)],
  ['sundae', 'Butterscotch Fudge', 1, one(180)],
  ['sundae', 'Death By Chocolate', 1, one(180), 'Bestseller'],
  ['sundae', 'Choco Nut Sundae', 1, one(180)],
  ['sundae', 'Lychee Salad', 1, one(180)],
  ['sundae', 'Hazelnut Chocolate', 1, one(180)],
  ['sundae', 'Dry Fruit Sundae', 1, one(180)],

  ['nutella', 'Nutella Brownie', 1, one(220)],
  ['nutella', 'Nutella Fudge', 1, one(220)],
  ['nutella', 'Nutella Lychee', 1, one(220)],

  ['falooda', 'Fruit Salad Ice Cream', 1, one(110)],
  ['falooda', 'Gudbud', 1, one(110)],
  ['falooda', 'Falooda', 1, one(110)],
  ['falooda', 'Fruit Falooda', 1, one(180)],

  ['icecream', 'Vanilla', 1, one(70)],
  ['icecream', 'Strawberry', 1, one(70)],
  ['icecream', 'Mango', 1, one(70)],
  ['icecream', 'Butterscotch', 1, one(70)],
  ['icecream', 'Chocolate', 1, one(90)],

  ['tropical', 'Jack Fruit Ice Cream', 1, one(90)],
  ['tropical', 'Tender Coconut Ice Cream', 1, one(90)],
  ['tropical', 'Fig & Honey Ice Cream', 1, one(90)],
  ['tropical', 'Avocado Ice Cream', 1, one(90)],
  ['tropical', 'Chikku Ice Cream', 1, one(70)],

  ['shakes', 'Oreo Shake', 1, one(90), 'Bestseller'],
  ['shakes', 'Belgian Chocolate Shake', 1, one(90)],
  ['shakes', 'Cold Coffee', 1, one(90)],
  ['shakes', 'Mango Shake', 1, one(90)],
  ['shakes', 'Iced Milo', 1, one(100)],
  ['shakes', 'Chocobar Shake', 1, one(110)],
  ['shakes', 'Strawberry Shake', 1, one(110)],
  ['shakes', 'Vanilla Shake', 1, one(110)],
  ['shakes', 'Nutella Shake', 1, one(130)],
  ['shakes', 'Mud Chocolate', 1, one(170)],
  ['shakes', 'Coffee Mud', 1, one(170)],
  ['shakes', 'Dry Fruit Shake', 1, one(170)],
  ['shakes', 'Mud Oreo', 1, one(170)],

  ['tshakes', 'Jack Fruit Shake', 1, one(130)],
  ['tshakes', 'Tender Coconut Shake', 1, one(130)],

  ['mojito', 'Blue Lime Mojito', 1, one(75)],
  ['mojito', 'Mint Mojito', 1, one(75)],
  ['mojito', 'Virgin Mojito', 1, one(75)],
  ['mojito', 'Passion Fruit Mojito', 1, one(75)],
  ['mojito', 'Strawberry Mojito', 1, one(75)],
];

export const defaultSettings = {
  is_open: '1',
  delivery_enabled: '1',
  delivery_fee: '30',
  free_delivery_above: '500',
  min_delivery_order: '150',
  gst_percent: '0',
  upi_id: '7933046183@indianbk',
  upi_name: 'Down Town Kayalpattinam',
  cod_enabled: '1', // cash on delivery
  cod_takeaway: '0', // pay at counter for takeaway
  cod_dinein: '0', // pay at counter for dine-in
  // name the bank shows after a UPI payment (checked on payment screenshots)
  upi_merchant_name: 'MMA FOODS',
  // opening hours (India time); the website takes orders only inside them
  hours_enabled: '0', // off until the shop sets its real hours in the admin panel
  open_time: '17:30',
  close_time: '23:30',
  closed_days: '', // e.g. "5" = closed on Fridays (0 = Sunday)
  // network receipt printer, used by the print helper on a shop computer
  printer_ip: '',
  printer_port: '9100',
  printer_width: '80',
  printer_auto: 'off', // off | new (when the order arrives) | accept (when you accept it)
};

// Short descriptions shown on the menu and in the item detail view.
export const descriptions = {
  'Fries Salted': 'Golden, crispy fries tossed in just the right pinch of salt. The classic side.',
  'Chilli Cheese Fries': 'Crispy fries smothered in warm cheese sauce with a spicy chilli kick.',
  'Fries Peri Peri': 'Hot fries shaken in our fiery peri peri seasoning. Tangy, smoky and addictive.',
  'Loaded Fries Chicken': 'Fries piled high with crispy chicken bites, creamy sauces and cheese.',
  'Chicken Popcorn': 'Bite-sized pieces of juicy chicken, coated and fried till crunchy.',
  'Chicken Mexican Loaded Fries': 'Fries loaded with spiced Mexican-style chicken, cheese and zesty sauces.',
  'Fried Chicken Burger': 'A thick crispy fried chicken fillet with lettuce and creamy mayo in a soft toasted bun.',
  'Veg Burger': 'Crunchy vegetable patty with fresh lettuce, tomato and our house sauce in a toasted bun.',
  'Chicken Pizza': 'Loaded with spiced chicken, onions, capsicum and plenty of melted mozzarella.',
  'Tandoori Paneer Pizza': 'Smoky tandoori-marinated paneer, onions and peppers on a cheesy crust.',
  'Fried Chicken Roll': 'Crispy fried chicken strips, crunchy veggies and sauces wrapped in a soft tortilla.',
  'Veg Roll': 'Spiced vegetables, fresh salad and creamy sauce rolled up in a warm tortilla.',
  'Chicken Sandwich': 'Toasted bread layered with tender chicken, veggies and creamy mayo.',
  'Veg Sandwich': 'Fresh cucumber, tomato and onion with chutney and butter in grilled bread.',
  'Paneer Sandwich': 'Spiced paneer filling with veggies, grilled crisp. A hearty vegetarian favourite.',
  'Fried Chicken': 'Our signature fried chicken: marinated, hand-breaded and fried crispy outside, juicy inside.',
  'Chicken Bucket (8 pcs)': 'Eight pieces of crispy fried chicken, classic or Nashville hot. Made for sharing with family and friends.',
  'Chicken Wings': 'Crispy fried wings with a spicy, saucy glaze. Get your fingers messy.',
  'Peri Peri Chicken Strips': 'Tender boneless chicken strips with a crunchy coat and a peri peri kick.',
  'DT Signature Sauce': 'Our secret house sauce: creamy, tangy and a little spicy. Great with everything.',
  'Tandoori Mayo': 'Creamy mayo with a smoky tandoori twist. Perfect with fries and chicken.',
  'Extra Cheese': 'Add an extra layer of melty cheese to any burger, pizza or fries.',
  'Oreo Shake': 'Thick, creamy shake blended with crushed Oreo cookies and vanilla ice cream.',
  'Belgian Chocolate Shake': 'Rich Belgian chocolate blended thick with ice cream. Pure indulgence.',
  'Cold Coffee': 'Chilled, frothy coffee blended with milk and ice cream. A cool pick-me-up.',
  'Mango Shake': 'Sweet ripe mango blended into a thick, creamy shake.',
  'Chocobar Shake': 'Chocolate-coated ice cream bar blended into a thick, nostalgic chocolate shake.',
  'Vanilla Shake': 'Classic thick vanilla shake, smooth and creamy, topped with whipped cream.',
  'Strawberry Shake': 'Fresh strawberry flavour blended thick with creamy ice cream.',
  'Mud Chocolate': 'Extra-thick chocolate shake loaded with brownie, fudge and chocolate sauce.',
  'Coffee Mud': 'Strong coffee meets thick chocolate fudge. Bold, rich and creamy.',
  'Dry Fruit Shake': 'Creamy shake loaded with cashews, almonds, pistachios and dates.',
  'Nutella Brownie': 'Warm chocolate brownie with Nutella and a scoop of ice cream.',
  'Nutella Fudge': 'Layers of Nutella, chocolate fudge and ice cream for serious chocolate lovers.',
  'Nutella Lychee': 'A surprising combo: juicy lychee with creamy Nutella and ice cream.',
  'Fruit Salad Ice Cream': 'Fresh seasonal fruits topped with a cool scoop of ice cream.',
  'Falooda': 'The classic: rose syrup, vermicelli, sabja seeds, jelly and ice cream in a tall glass.',
  'Gudbud': 'A layered glass of ice creams, fruits, jelly, nuts and syrups. A bit of everything.',
  'Vanilla': 'A scoop of smooth, creamy classic vanilla ice cream.',
  'Strawberry': 'A scoop of fruity, creamy strawberry ice cream.',
  'Chocolate': 'A scoop of rich, velvety chocolate ice cream.',
  'Mango': 'A scoop of sweet, tropical mango ice cream.',
  'Butterscotch': 'A scoop of creamy butterscotch ice cream with crunchy caramel bits.',
  'Oreo Beach': 'Vanilla and chocolate ice cream with crushed Oreos, chocolate sauce and whipped cream.',
  'Fifty Fifty': 'Two flavours, one sundae: half strawberry, half chocolate, fully delicious.',
  'Mango Punch': 'Mango ice cream with fresh mango, mango syrup and whipped cream.',
  'Mexican Brownie': 'Fudgy brownie topped with ice cream, chocolate sauce and nuts.',
  'Chocolate Fudge': 'Chocolate ice cream drowned in hot chocolate fudge sauce.',
  'Coffee Moca Fudge': 'Coffee and chocolate ice cream with mocha fudge sauce.',
  'Butterscotch Fudge': 'Butterscotch ice cream with warm caramel fudge and crunchy praline.',
  'Death By Chocolate': 'Brownie, chocolate ice cream, chocolate sauce and more chocolate. Our bestseller.',
  'Nashville Burger': 'Crispy chicken fillet dunked in fiery Nashville hot spice, with pickles and cool mayo in a toasted bun.',
  'Nashville Fried Chicken': 'Our fried chicken brushed with smoky, cayenne-hot Nashville oil. Crunchy, spicy and juicy.',
  'Nashville Chicken Wings': 'Crispy wings tossed in Nashville hot spice. Bring something cold to drink.',
  'Fruit Falooda': 'Falooda loaded with fresh fruit pieces, jelly, sabja seeds and a scoop of ice cream.',
  'Jack Fruit Ice Cream': 'Creamy ice cream made with sweet, fragrant ripe jackfruit.',
  'Tender Coconut Ice Cream': 'Light, creamy ice cream with soft bits of tender coconut.',
  'Fig & Honey Ice Cream': 'Rich ice cream swirled with figs and golden honey.',
  'Avocado Ice Cream': 'Smooth, buttery avocado ice cream. Surprisingly delicious.',
  'Chikku Ice Cream': 'Sweet, malty sapota (chikku) blended into creamy ice cream.',
  'Iced Milo': 'Chilled chocolate-malt Milo shaken with milk and ice.',
  'Nutella Shake': 'Thick shake blended with Nutella and ice cream, topped with chocolate drizzle.',
  'Mud Oreo': 'Extra-thick Oreo shake loaded with crushed cookies, fudge and chocolate sauce.',
  'Jack Fruit Shake': 'Thick, creamy shake blended with ripe jackfruit.',
  'Tender Coconut Shake': 'Cool, creamy shake made with tender coconut and ice cream.',
  'Blue Lime Mojito': 'Fizzy blue curaçao and lime cooler with mint and ice.',
  'Mint Mojito': 'Fresh mint, lime and soda over crushed ice. The classic refresher.',
  'Virgin Mojito': 'Lime, mint, sugar and soda. Light, zesty and cool.',
  'Passion Fruit Mojito': 'Tangy passion fruit with lime, mint and fizzy soda.',
  'Strawberry Mojito': 'Strawberry, lime and mint topped up with soda and ice.',
  'Choco Nut Sundae': 'Chocolate ice cream loaded with roasted nuts and chocolate sauce.',
  'Lychee Salad': 'Juicy lychees with fresh fruits and creamy vanilla ice cream.',
  'Hazelnut Chocolate': 'Hazelnut and chocolate ice cream with chocolate sauce and crunchy nuts.',
  'Dry Fruit Sundae': 'Rich ice cream loaded with cashews, almonds, pistachios and raisins.',
};

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Items with no stock photo yet (the shop can upload one from the admin Menu tab)
const noPhoto = new Set(['Chikku Ice Cream']);
export const imageFor = (name) => (name in descriptions && !noPhoto.has(name) ? `/img/menu/${slug(name)}.jpg` : null);
