'use strict';

function toMinutes(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * Tell whether `date` (local time) falls inside the working hours.
 * `start === end` means the whole day. `end < start` means the range crosses midnight;
 * the part after midnight belongs to the day the range started on.
 */
function isWithinWorkHours(date, workHours) {
  const start = toMinutes(workHours.start);
  const end = toMinutes(workHours.end);
  const minute = date.getHours() * 60 + date.getMinutes();
  const day = date.getDay();
  const previousDay = (day + 6) % 7;
  const days = workHours.days;

  if (start === end) return days.includes(day);
  if (start < end) return days.includes(day) && minute >= start && minute < end;
  if (minute >= start) return days.includes(day);
  if (minute < end) return days.includes(previousDay);
  return false;
}

module.exports = { isWithinWorkHours };
