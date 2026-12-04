import { describe, expect, it } from 'vitest';
import { validatePortableHandoverData } from './handover';
import { parseCommand } from './commands';

describe('handover contracts', () => {
  it('normalizes strict create and resolve commands', () => {
    expect(parseCommand({type:'handover.create',shiftDate:'2026-12-04',category:'machine',note:'  Check PM2 bearing  ',lineId:'PM2',jobId:'job-1'})).toEqual({type:'handover.create',shiftDate:'2026-12-04',category:'machine',note:'Check PM2 bearing',lineId:'PM2',jobId:'job-1'});
    expect(parseCommand({type:'handover.resolve',handoverId:'note-1'})).toEqual({type:'handover.resolve',handoverId:'note-1'});
    expect(() => parseCommand({type:'handover.create',shiftDate:'2026-02-30',category:'machine',note:'x'})).toThrow(/valid calendar/i);
    expect(() => parseCommand({type:'handover.create',shiftDate:'2026-12-04',category:'other',note:'x'})).toThrow(/category/i);
    expect(() => parseCommand({type:'handover.create',shiftDate:'2026-12-04',category:'reminder',note:' '})).toThrow(/blank/i);
  });

  it('validates portable notes and resolution pairs', () => {
    const row={id:'note-1',shiftDate:'2026-12-04',category:'unfinished',note:'Continue the run',lineId:'PM1',jobId:'job-1',sourceOrderId:null,jobLabelSnapshot:'5220 · DO-1',orderLabelSnapshot:null,createdAt:'2026-12-04T01:00:00.000Z',createdByUsername:'planner',resolvedAt:null,resolvedByUsername:null};
    expect(validatePortableHandoverData({notes:[row]})).toEqual({notes:[row]});
    expect(() => validatePortableHandoverData({notes:[{...row,resolvedAt:'2026-12-04T02:00:00.000Z'}]})).toThrow(/resolution fields/i);
    expect(() => validatePortableHandoverData({notes:[{...row,resolvedAt:'2026-12-03T23:00:00.000Z',resolvedByUsername:'planner'}]})).toThrow(/before createdAt/i);
    expect(() => validatePortableHandoverData({notes:[row,{...row}]})).toThrow(/duplicate ids/i);
  });
});
