import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test';
import { Interrupt } from '../src/interrupt';

const exit = spyOn(process, 'exit');
beforeEach(() => void exit.mockReset().mockImplementation(() => null as never));
afterAll(() => exit.mockRestore());

test('a closed terminal stops the work, but never its cleanup', () => {
    const interrupt = new Interrupt();
    // the shell passes it on, and the kernel sends it again.
    interrupt.trigger('SIGHUP');
    interrupt.trigger('SIGHUP');
    expect(interrupt.signal.aborted).toBe(true);
    expect(exit).not.toHaveBeenCalled();
});

test('the second Ctrl+C exits once the screen is closed, and a third changes nothing', async () => {
    const interrupt = new Interrupt();
    const steps: string[] = [];
    interrupt.onForce(async () => {
        await Bun.sleep(5);
        steps.push('screen');
    });
    interrupt.onForce(() => void steps.push('cleanup'));
    interrupt.trigger('SIGINT');
    interrupt.trigger('SIGINT');
    interrupt.trigger('SIGINT');
    while (!exit.mock.calls.length) await Bun.sleep(1);
    expect(steps).toEqual(['cleanup', 'screen']);
    expect(exit.mock.calls).toEqual([[130]]);
});
