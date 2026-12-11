const Area = require('../models/Area');

async function populateGuest(booking) {
  if (booking.guestModel !== 'Guest') {
    await booking.populate({ path: 'guest', select: 'name email', model: 'User' });
    return;
  }

  const area = await Area.findById(booking.area?._id || booking.area).select('owner').lean();
  if (!area || !booking.guest) {
    booking.guest = null;
    return;
  }

  await booking.populate({
    path: 'guest',
    select: 'name phone cpf birthDate',
    model: 'Guest',
    match: { owner: area.owner }
  });
}

async function populateGuests(bookings) {
  for (const booking of bookings) await populateGuest(booking);
}

module.exports = { populateGuest, populateGuests };
