import { styled } from 'styled-components';

export const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 0.45rem;
  width: 100%;
  min-width: 0;
  color: var(--t-color-text-light);
  font-weight: normal;
  & > button {
    display: flex;
    border: 0;
    padding: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  & > button[data-drag] {
    cursor: grab;
  }
  & > button:last-child {
    margin-inline-start: auto;
  }
  & > span,
  & > button[data-label] {
    display: block;
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
    min-width: 0;
    margin-inline-end: auto;
  }
`;

export const ScreenReaderLabel = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
`;
