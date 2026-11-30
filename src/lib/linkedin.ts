/**
 * LinkedIn "Add to profile" link for a certification. It opens LinkedIn's own form with the fields filled in; the
 * person reviews and saves it themselves, so nothing is posted or shared without their action on LinkedIn.
 * https://www.linkedin.com/profile/add?startTask=CERTIFICATION_NAME ...
 */
export interface LinkedInCertificationInput {
  name: string;
  organizationName: string;
  issuedAt: Date | null;
  certificateId: string;
  certificateUrl: string;
}

export function linkedInAddToProfileUrl(i: LinkedInCertificationInput): string {
  const q = new URLSearchParams({
    startTask: 'CERTIFICATION_NAME',
    name: i.name,
    organizationName: i.organizationName,
    certId: i.certificateId,
    certUrl: i.certificateUrl,
  });
  if (i.issuedAt && !Number.isNaN(i.issuedAt.getTime())) {
    q.set('issueYear', String(i.issuedAt.getUTCFullYear()));
    q.set('issueMonth', String(i.issuedAt.getUTCMonth() + 1));
  }
  return `https://www.linkedin.com/profile/add?${q.toString()}`;
}
