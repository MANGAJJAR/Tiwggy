import type { CSSProperties } from 'react';
import { Food, kindOf } from './Food';

/** A steel plate seen from above: one large helping in the middle, up to six bowls around it. */
export function Thali({ dishes, className = '' }: { dishes: string[]; className?: string }) {
  const seats = dishes.length <= 1 ? 0 : 6;
  return (
    <div className={`thali ${className}`} aria-hidden="true">
      {dishes[0] && <span key={kindOf(dishes[0])} className={`seat middle ${seats ? '' : 'alone'}`}><Food name={dishes[0]} /></span>}
      {Array.from({ length: 6 }, (_, i) => {
        const angle = ((i * 60 - 90) * Math.PI) / 180;
        const place = { left: `${50 + Math.cos(angle) * 33}%`, top: `${50 + Math.sin(angle) * 33}%`, '--turn': i } as CSSProperties;
        const dish = dishes[i + 1];
        if (!seats && dishes.length) return null;
        return <span key={i} className="seat" style={place}>{dish ? <Food key={kindOf(dish)} name={dish} /> : <i />}</span>;
      })}
    </div>
  );
}

/** What each place on the plate would like to hold, best first. A dish the person cannot eat never gets a place. */
const WISHES = [
  ['Hyderabadi Chicken Biryani', 'Egg Biryani', 'Veg Dum Biryani', 'Paneer Biryani', 'Lemon Rice', 'Schezwan Fried Rice', 'Millet Khichdi', 'Jeera Rice', 'Rava Upma', 'Masala Dosa'],
  ['Butter Chicken', 'Chettinad Chicken', 'Paneer Butter Masala', 'Kadai Paneer', 'Chilli Paneer', 'Veg Manchurian', 'Sprouts Chaat'],
  ['Gulab Jamun', 'Rasmalai', 'Fruit Custard', 'Peanut Chikki', 'Chocolate Brownie'],
  ['Prawn Curry', 'Crab Masala', 'Dal Makhani', 'Pav Bhaji', 'Chole Bhature', 'Quinoa Salad', 'Jeera Rice'],
  ['Medu Vada', 'Pani Puri', 'Vada Pav', 'Aloo Paratha', 'Dabeli'],
  ['Fish Fry', 'Rogan Josh', 'Paneer Tikka Salad', 'Bhel Puri', 'Veg Hakka Noodles', 'Millet Khichdi'],
  ['Idli Sambar', 'Masala Dosa', 'Sprouts Chaat', 'Chicken Kathi Roll', 'Rava Upma', 'Mysore Masala Dosa'],
];
export function plateFor(kinds: string[]): string[] {
  const left = new Set(kinds);
  const take = (k: string | undefined) => { if (k) left.delete(k); return k; };
  const plate = WISHES.map((wish) => take(wish.find((k) => left.has(k))));
  return plate.map((k) => k ?? take([...left][0]) ?? '');
}
