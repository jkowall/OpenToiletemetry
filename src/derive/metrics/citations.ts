import type { MetricDef } from '../../contracts/derived.ts'
import { MIN_VALID_VOID_ML } from '../../contracts/models.ts'

type Citation = NonNullable<MetricDef['citation']>

/**
 * The ICS terminology report. Name and DOI belong to the same paper: 10.1002/nau.10052 is
 * Abrams et al., "The standardisation of terminology of lower urinary tract function"
 * (Neurourol Urodyn 2002;21:167-178), which defines flow time as the time over which
 * measurable flow occurs and average flow rate as voided volume divided by flow time.
 * (An earlier version of this entry named Schafer et al., Good Urodynamic Practices, whose
 * DOI is 10.1002/nau.10066: a different paper.)
 */
export const ICS_TERMINOLOGY_2002: Citation = {
  text: 'Abrams et al. 2002, The standardisation of terminology of lower urinary tract function (International Continence Society), Neurourol Urodyn, doi:10.1002/nau.10052 (flow time and average flow rate definitions)',
  url: 'https://doi.org/10.1002/nau.10052',
}

/**
 * The personal fit is ADAPTED from Bray et al., not their method: the paper anchors each
 * regression with an observation at the origin; this project fits only measured eligible
 * voids with a free intercept, and applies its own eligibility cutoff (MIN_VALID_VOID_ML).
 */
export const BRAY_2016: Citation = {
  text: `Adapted from Bray et al. 2016, Int J Urol, doi:10.1111/iju.13099 (the sqrt(Qmax) on sqrt(V) relation; this project uses a free intercept, no origin observation and its own eligibility cutoff of ${MIN_VALID_VOID_ML} mL)`,
  url: 'https://doi.org/10.1111/iju.13099',
}

export const YANG_2014: Citation = {
  text: 'Yang et al. 2014, PNAS, doi:10.1073/pnas.1402289111 (urethral exit area scaling)',
  url: 'https://doi.org/10.1073/pnas.1402289111',
}

/**
 * "Hydrodynamics of defecation", Soft Matter 2017, 13, 4960. The published author order is
 * Yang, LaMarca, Kaminski, Chu, Hu (Hu is the LAST author), so the short form is
 * "Yang et al."; an earlier "Yang, Hu et al." read as if Hu were the second author.
 */
export const YANG_2017: Citation = {
  text: 'Yang et al. 2017, Soft Matter, doi:10.1039/C6SM02795D (extrusion speed)',
  url: 'https://doi.org/10.1039/C6SM02795D',
}

/** The earlier name of YANG_2017, kept so existing imports keep working. */
export const YANG_HU_2017: Citation = YANG_2017

export const ROSE_2015: Citation = {
  text: 'Rose et al. 2015, Crit Rev Environ Sci Technol (stool mass anchors)',
  url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC4500995',
}

export const LEVITT_DUANE_1972: Citation = {
  text: 'Levitt and Duane 1972, N Engl J Med (floating stools are gas)',
  url: 'https://doi.org/10.1056/NEJM197205042861804',
}

export const CIE_LAB: Citation = {
  text: 'CIE 15:2004 Colorimetry; sRGB per IEC 61966-2-1 (D65 white)',
}
