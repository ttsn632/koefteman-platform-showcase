const categoryImages = {
  'KÖFTE IM BROT': './images/koefte-sandwich.svg',
  'KÖFTE MIT POMMES': './images/koefte-fries.svg',
  SPIESSBRATEN: './images/spiessbraten.svg',
  TOAST: './images/toast.svg',
  'GETRÄNKE': './images/drink.svg',
};

const categories = [
  { name: 'KÖFTE IM BROT', products: [['Köfte Classic', 'Saftige Köfte im Brot mit frischem Salat.', 750], ['Chili Köfte', 'Köfte, würzig und klar.', 800], ['Chili Cheese Köfte', 'Köfte mit Chili Cheese Sauce.', 850], ['Köfte Mediterran', 'Köfte mit mediterraner Note.', 800], ['Köfte Yunanaki', 'Köfte mit Schafskäse und Kräutern.', 800], ['Köfte Balkan', 'Köfte mit Ajvar und Zwiebeln.', 790], ['Köfte Onion', 'Köfte mit gebratenen Zwiebeln.', 780]] },
  { name: 'KÖFTE MIT POMMES', products: [['Köfte Classic mit Pommes', 'Köfte Classic mit knusprigen Pommes.', 1050], ['Chili Cheese mit Pommes', 'Köfte mit Pommes und Chili Cheese Sauce.', 1150]] },
  { name: 'SPIESSBRATEN', products: [['Spießbraten Brötchen', 'Zarter Spießbraten im Brötchen.', 700], ['Spießbraten mit Pommes', 'Spießbraten und knusprige Pommes.', 1000]] },
  { name: 'TOAST', products: [['Köfte Toast', 'Getoastetes Brot, Köfte und Käse.', 650], ['Chili Cheese Toast', 'Toast mit Köfte und Chili Cheese Sauce.', 700]] },
  { name: 'GETRÄNKE', products: [['Cola', '0,33 l', 250], ['Wasser still', '0,5 l', 250], ['Wasser mit Kohlensäure', '0,5 l', 250], ['Ayran', '0,25 l', 250], ['Sprite', '0,33 l', 250], ['Eistee Zitrone', '0,33 l', 250], ['Eistee Pfirsisch', '0,33 l', 250]] },
];

const toppings = [['Butter', 50], ['Cheddar', 100], ['Jalapeño', 50], ['Gouda', 80], ['Schafskäse', 120], ['Tomate', 40], ['Zwiebel', 40]];
const sauces = [['Knoblauchsauce', 50], ['Chilliöl', 50], ['Barbecue Sauce', 50], ['Joghurt', 50], ['Chillisauce', 50], ['Chilli Cheese Sauce', 100], ['Ajvar', 50]];
const drinks = categories.at(-1).products;
const cart = [];
let activeProduct = null;

const format = (cents) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const catalog = document.querySelector('#catalog');
const navigation = document.querySelector('#category-nav');
const overlay = document.querySelector('[data-overlay]');
const productDrawer = document.querySelector('[data-product-drawer]');
const cartDrawer = document.querySelector('[data-cart-drawer]');

categories.forEach((category, categoryIndex) => {
  const id = `category-${categoryIndex}`;
  const image = categoryImages[category.name];
  navigation.insertAdjacentHTML('beforeend', `<a href="#${id}">${category.name}</a>`);
  const section = document.createElement('section');
  section.className = 'category';
  section.id = id;
  section.innerHTML = `<h2 class="category-title">${category.name}</h2><div class="product-list"></div>`;

  category.products.forEach(([name, description, price]) => {
    const row = document.querySelector('#product-template').content.cloneNode(true);
    const productImage = row.querySelector('.product-image');
    productImage.src = image;
    productImage.alt = name;
    row.querySelector('.product-name').textContent = name;
    row.querySelector('.product-description').textContent = description;
    row.querySelector('.product-price').textContent = format(price);
    row.querySelector('button').addEventListener('click', () => openProduct({ name, description, price, image, isDrink: category.name === 'GETRÄNKE' }));
    section.querySelector('.product-list').append(row);
  });

  catalog.append(section);
});

function openProduct(product) {
  activeProduct = product;
  const options = product.isDrink ? '' : optionSection('TOPPINGS', toppings, 'topping') + optionSection('SAUCEN', sauces, 'sauce') + optionSection('ETWAS ZU TRINKEN?', drinks, 'drink', 'Optional – du kannst auch ohne Getränk fortfahren.');
  productDrawer.innerHTML = `<button class="drawer-close" type="button" data-close>×</button><img class="drawer-product-image" src="${product.image}" alt="${product.name}"><p class="drawer-label">PRODUKT AUSWÄHLEN</p><h2>${product.name}</h2><p class="drawer-base-price">${format(product.price)}</p><p class="drawer-description">${product.description}</p>${options}<div class="drawer-footer"><strong class="drawer-total" data-drawer-total>GESAMT · ${format(product.price)}</strong><button class="add-button" type="button" data-add>IN DEN WARENKORB · ${format(product.price)}</button></div>`;
  productDrawer.querySelectorAll('input').forEach((input) => input.addEventListener('change', updateProductTotal));
  productDrawer.querySelector('[data-close]').addEventListener('click', closeDrawers);
  productDrawer.querySelector('[data-add]').addEventListener('click', addProductToCart);
  showDrawer(productDrawer);
}

function optionSection(title, choices, type, note = '') {
  return `<section class="option-section"><h3>${title}</h3>${note ? `<p>${note}</p>` : ''}${choices.map(([name, price]) => `<label class="choice"><input type="checkbox" data-type="${type}" data-name="${name}" data-price="${price}" /><span>${name}</span><strong>+${format(price)}</strong></label>`).join('')}</section>`;
}
function selected(type) { return [...productDrawer.querySelectorAll(`input[data-type="${type}"]:checked`)]; }
function updateProductTotal() {
  const selectedExtras = [...productDrawer.querySelectorAll('input:checked')];
  const total = activeProduct.price + selectedExtras.reduce((sum, input) => sum + Number(input.dataset.price), 0);
  productDrawer.querySelector('[data-drawer-total]').textContent = `GESAMT · ${format(total)}`;
  productDrawer.querySelector('[data-add]').textContent = `IN DEN WARENKORB · ${format(total)}`;
}
function addProductToCart() {
  const extras = [...selected('topping'), ...selected('sauce')].map((input) => ({ name: input.dataset.name, price: Number(input.dataset.price) }));
  const chosenDrinks = selected('drink').map((input) => ({ name: input.dataset.name, price: Number(input.dataset.price), description: 'Getränk' }));
  const price = activeProduct.price + extras.reduce((sum, item) => sum + item.price, 0);
  cart.push({ ...activeProduct, price, extras });
  chosenDrinks.forEach((drink) => cart.push({ ...drink, extras: [] }));
  updateCartCount();
  closeDrawers();
}
function updateCartCount() { document.querySelector('[data-cart-count]').textContent = `(${cart.length})`; }
function openCart() {
  const lines = cart.length ? cart.map((item) => `<div class="cart-line"><div class="cart-line-top"><span>${item.name}</span><span>${format(item.price)}</span></div>${item.extras?.length ? `<p class="cart-line-options">+ ${item.extras.map((extra) => extra.name).join(' · ')}</p>` : ''}</div>`).join('') : '<p class="cart-empty">Dein Warenkorb ist noch leer.</p>';
  const total = cart.reduce((sum, item) => sum + item.price, 0);
  cartDrawer.innerHTML = `<button class="drawer-close" type="button" data-close>×</button><p class="drawer-label">BESTELLÜBERSICHT</p><h2>WARENKORB</h2><div class="cart-lines">${lines}</div><div class="cart-total"><span>Gesamt</span><span>${format(total)}</span></div><button class="checkout-button" type="button">ZUR KASSE</button>`;
  cartDrawer.querySelector('[data-close]').addEventListener('click', closeDrawers);
  showDrawer(cartDrawer);
}
function showDrawer(drawer) { overlay.hidden = false; drawer.classList.add('is-open'); drawer.setAttribute('aria-hidden', 'false'); }
function closeDrawers() { overlay.hidden = true; [productDrawer, cartDrawer].forEach((drawer) => { drawer.classList.remove('is-open'); drawer.setAttribute('aria-hidden', 'true'); }); }
document.querySelector('[data-open-cart]').addEventListener('click', openCart);
overlay.addEventListener('click', closeDrawers);
