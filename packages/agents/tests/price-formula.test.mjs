// Usta's price formula (src/priceFormula.ts), the owner's word of 03.11.2026 ("nimm bitte 7% als gebühr") and of 04.11.2026
// (the VAT was counted twice): gross cost × factor (default 3) + payment costs (default 7 %), rounded up to the next
// ,00 / ,50 / ,90, no VAT added; a net cost is made gross first (net × (1 + VAT of the product)). Every step in whole
// cents (half up) so the calculation line adds up. Pure; synthetic numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const f=await load('priceFormula.ts');

test('the owner\'s case: EK brutto 2,14 € × 3 + 7 % = 6,87 € → 6,90 €, no VAT on top; the line on the card',()=>{
 const c=f.suggestPrice(214,7,undefined,'EK brutto',true);
 assert.deepEqual([c.costGrossCents,c.afterFactorCents,c.afterFeeCents,c.grossCents,c.priceCents],[214,642,687,687,690]);
 assert.equal(c.line,'EK brutto 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €');
 // the VAT is never counted twice: before, 2,14 brutto × 3 × 1,07 × 1,07 = 7,35 → 7,50
 assert.notEqual(c.priceCents,750);
 assert.deepEqual(f.DEFAULT_PRICE_FORMULA,{factor:3,feePercent:7});
});

test('a net EK is made gross first: EK 2,00 € + 7 % MwSt. = 2,14 € × 3 + 7 % → 6,90 €, the same price as its gross EK',()=>{
 const c=f.suggestPrice(200,7);
 assert.deepEqual([c.costGrossCents,c.afterFactorCents,c.afterFeeCents,c.grossCents,c.priceCents],[214,642,687,687,690]);
 assert.equal(c.line,'EK 2,00 € + 7 % MwSt. = 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €');
 assert.equal(c.priceCents,f.suggestPrice(214,7,undefined,'EK brutto',true).priceCents);
});

test('7 % (food, milk drinks) and 19 % (drinks) give different prices from the same net cost; the same gross cost gives one price',()=>{
 const food=f.suggestPrice(70,7), drink=f.suggestPrice(70,19);
 // 0,70 + 7 % = 0,75 × 3 = 2,25 + 7 % = 2,41 → 2,50 / 0,70 + 19 % = 0,83 × 3 = 2,49 + 7 % = 2,66 → 2,90
 assert.deepEqual([food.costGrossCents,food.afterFeeCents,food.grossCents,food.priceCents],[75,241,241,250]);
 assert.deepEqual([drink.costGrossCents,drink.grossCents,drink.priceCents],[83,266,290]);
 assert.equal(drink.line,'EK 0,70 € + 19 % MwSt. = 0,83 € × 3 = 2,49 € + 7 % = 2,66 € → 2,90 €');
 assert.equal(f.suggestPrice(83,7,undefined,'EK brutto',true).priceCents,f.suggestPrice(83,19,undefined,'EK brutto',true).priceCents);
});

test('rounding: up to the next ,00 / ,50 / ,90, never down; a nice price stays',()=>{
 const cases=[[600,600],[601,650],[642,650],[650,650],[651,690],[687,690],[690,690],[691,700],[699,700],[1,50],[50,50],[99,100],[1290,1290],[1291,1300],[99999,100000]];
 for(const [raw,nice] of cases) assert.equal(f.roundNice(raw),nice,`${raw} → ${nice}`);
 for(let c=1;c<3000;c++){const n=f.roundNice(c);assert.ok(n>=c&&n-c<50&&[0,50,90].includes(n%100),`${c} → ${n}`);}
});

test('half-up cents at each step without floating point drift',()=>{
 // 1,50 + 7 % = 1,605 → 1,61; × 3 = 4,83; + 7 % = 5,1681 → 5,17 → 5,50
 const c=f.suggestPrice(150,7);
 assert.deepEqual([c.costGrossCents,c.afterFeeCents,c.grossCents,c.priceCents],[161,517,517,550]);
 // factor with decimals and another fee: 2,00 + 19 % = 2,38; × 2,5 = 5,95; + 2,5 % = 6,09875 → 6,10 → 6,50
 const d=f.suggestPrice(200,19,{factor:2.5,feePercent:2.5});
 assert.deepEqual([d.costGrossCents,d.afterFactorCents,d.afterFeeCents,d.grossCents,d.priceCents],[238,595,610,610,650]);
 assert.equal(d.line,'EK 2,00 € + 19 % MwSt. = 2,38 € × 2,5 = 5,95 € + 2,5 % = 6,10 € → 6,50 €');
});

test('no payment costs: the step is left out of the line; a cost label for the food cost (net, made gross first)',()=>{
 const c=f.suggestPrice(220,7,{factor:3,feePercent:0},'Wareneinsatz');
 assert.equal(c.line,'Wareneinsatz 2,20 € + 7 % MwSt. = 2,35 € × 3 = 7,05 € → 7,50 €');
 assert.equal(f.suggestPrice(235,7,{factor:3,feePercent:0},'EK brutto',true).line,'EK brutto 2,35 € × 3 = 7,05 € → 7,50 €');
});

test('unusable input gives no price: no cost, a VAT other than 7 or 19',()=>{
 for(const [cost,rate] of [[0,7],[-5,7],[1.5,7],[NaN,7],[200,0],[200,10],[200,'7']]) assert.equal(f.suggestPrice(cost,rate),null,`${cost}/${rate}`);
});

test('settings: defaults without a row or for values out of range; stored numerics as strings',()=>{
 assert.deepEqual(f.priceFormulaFrom(null),{factor:3,feePercent:7});
 assert.deepEqual(f.priceFormulaFrom({}),{factor:3,feePercent:7});
 assert.deepEqual(f.priceFormulaFrom({priceFactor:'3.50',priceFeePercent:'5.00'}),{factor:3.5,feePercent:5});
 assert.deepEqual(f.priceFormulaFrom({priceFactor:0.5,priceFeePercent:-1}),{factor:3,feePercent:7});
 assert.deepEqual(f.priceFormulaFrom({priceFactor:21,priceFeePercent:31}),{factor:3,feePercent:7});
 assert.deepEqual(f.priceFormulaFrom({priceFactor:'x',priceFeePercent:''}),{factor:3,feePercent:7});
 assert.deepEqual(f.priceFormulaFrom({priceFactor:1,priceFeePercent:0}),{factor:1,feePercent:0});
 assert.equal(f.priceFormulaText({factor:3,feePercent:7}),'Einkaufspreis brutto (inkl. MwSt.; ein Netto-EK zuerst plus MwSt. des Produkts) × 3, plus 7 % Zahlungskosten, aufgerundet auf ,00 / ,50 / ,90 (keine MwSt. obendrauf)');
});
