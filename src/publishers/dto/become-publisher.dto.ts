import { Matches } from 'class-validator';

/** A student starts to report (R-41): the month of his first report. */
export class BecomePublisherDto {
  /** YYYY-MM — the month his first report is for. */
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  firstReportMonth!: string;
}
