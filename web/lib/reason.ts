/** Missing-data reasons may cite several aliases for one measurement. Describe the
 * individual inputs in ordinary language while retaining ambiguity and range guards. */
const fields: Readonly<Record<string, string>> = {
  'scores.bathroomHabitsScore': 'bathroom habits score',
  'scores.gutHealthScore': 'gut health score',
  'scores.hydrationScore': 'hydration score',
  'scores.bristolStoolScale': 'Bristol type',
  'user-input.bss': 'Bristol type', bss: 'Bristol type',
  'active-time.pee': 'urination active time', 'active-time.poo': 'stool active time',
  'urine.flow.avg': 'average flow', 'urine.flow.max': 'peak flow',
  'urine.volume': 'void volume', 'urine.color.avg': 'urine colour',
  'urine.osmolality.max-estimate': 'osmolality estimate',
  'poo.buoyancy': 'stool buoyancy', 'poo.volume': 'stool volume class', 'poo.diameter': 'stool diameter class',
  'bathroomHabits.activeEvacuationTimeS': 'active evacuation time',
  'bathroom-habits.active-evacuation-time-s': 'active evacuation time',
  'bathroomHabits.numberOfEvacuations': 'evacuation count',
  'bathroom-habits.total-number-evacuations': 'evacuation count',
  'bathroomHabits.timeToFirstEvacuationS': 'time to first movement',
  'bathroom-habits.time-to-first-evacuation-s': 'time to first movement',
  'poo.time-to-first-evacuation': 'time to first movement',
  'bathroomHabits.totalTpWads': 'paper count', 'bathroom-habits.total-number-tp-wads': 'paper count',
  'bathroomHabits.wrapUpTimeS': 'wrap-up time', 'bathroom-habits.wrapup-time-s': 'wrap-up time',
}

function fieldName(key: string): string {
  return Object.hasOwn(fields, key) ? fields[key]! : key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]/g, ' ').toLowerCase()
}

export function readableReason(reason: string | null): string | null {
  if (!reason) return reason
  if (/^[\w.-]+ not present(;\s*[\w.-]+ not present)*$/i.test(reason)) {
    const names = [...new Set(reason.split(/;\s*/).map(s => fieldName(s.split(' ')[0]!)))]
    const subject = names.join(' and ')
    return subject[0]!.toUpperCase() + subject.slice(1) + (names.length > 1 ? ' were' : ' was') + ' not reported.'
  }
  return reason.replace(/\b(?:urine|poo|stool|scores|bathroomHabits|bathroom-habits|active-time|user-input)(?:\.[\w-]+)+/g, fieldName)
}
