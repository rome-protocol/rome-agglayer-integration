import { Oops } from "./Oops";
import { NOT_FOUND_LINE, NOT_FOUND_TITLE } from "./pageErrors";

/** An address the app does not have. */
export default function NotFound() {
  return (
    <Oops title={NOT_FOUND_TITLE} line={NOT_FOUND_LINE}>
      <a className="sg-cta" href="/">Bridge</a>
    </Oops>
  );
}
