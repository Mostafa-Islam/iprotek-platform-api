/**
 * File: src/app.controller.spec.ts
 * Purpose: Unit test of the root route's answer. The two classes are made directly: starting Nest for it took seconds on a busy
 *          machine. The wiring of the whole app is checked by test/app.e2e-spec.ts.
 */
import { AppController } from "./app.controller.js";
import { AppService } from "./app.service.js";

describe("AppController", () => {
    it('should return "Hello World!"', () => {
        expect(new AppController(new AppService()).getHello()).toBe("Hello World!");
    });
});
