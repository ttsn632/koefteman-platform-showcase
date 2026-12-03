-- Self-service kiosk (docs/KIOSK.md): orders a customer places on the kiosk tablet carry their own channel, `kiosk`, next
-- to online, counter (Theke) and phone. Owner 30.11.2026: the Windows tablet becomes a kiosk "wie am anfang", the
-- customer orders by themselves and pays by card on the kiosk's own SumUp Solo; the order goes to the kitchen and to
-- HelloCash as channel 'kiosk', like counter orders.
-- Its own file: a new enum value can be used only once the transaction that added it has committed
-- (202611301802_kiosk.sql uses it).
alter type public.order_channel add value if not exists 'kiosk';
comment on type public.order_channel is
  'Where an order was placed: online (shop), counter (Theke), phone (Theke, Telefon · später), kiosk (self-service kiosk, docs/KIOSK.md).';
